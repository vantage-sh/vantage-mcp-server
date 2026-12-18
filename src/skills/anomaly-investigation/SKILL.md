---
name: anomaly-investigation
description: Finds and investigates cost anomaly alerts to explain why cloud costs spiked. Use when a user asks about cost anomalies or a cost spike, shares an anomaly alert token, or wants the anomalies in a Cost Report investigated. Load it before calling list-anomalies or get-anomaly.
tools: [list-anomalies, get-anomaly, get-cost-report, query-costs, list-costs, get-provider-resource, list-cost-reports]
---

# Skill: Anomaly Investigation

Keep the investigation read-only. Leave alert status and feedback unchanged.

## Step 1: Fetch the Anomaly

If the user gave an anomaly alert token, call `get-anomaly`.

```
get-anomaly({ anomaly_alert_token: "<token>" })
```

Otherwise, call `list-anomalies`. Pass `cost_report_token` when the user names a report. If they gave only its title, find it with `list-cost-reports({ q: "<title>" })` and clarify ambiguous matches.

- `start_date` and `end_date` are inclusive and filter on the day costs spiked. For “yesterday”, set both to yesterday's date. If no alerts match, explain that Vantage can record an alert several days after the spike.
- Follow `pagination.nextPage` while `pagination.hasNextPage` is true before comparing alerts. If the user only wants a list, summarize the matches and stop.
- For an investigation, choose the requested alert. By default, pick the `active` alert with the largest `amount - seven_day_average` and explain the choice. If none qualify, say so. Listed alerts already contain the fields below.

| Field                             | Description                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| `provider`, `service`, `category` | The cost series that spiked. `category` can be null                                 |
| `amount`                          | Cost of that series on the day of the spike                                         |
| `previous_amount`                 | Cost on the day before the spike                                                    |
| `seven_day_average`               | Average daily cost over the seven days before the spike (baseline)                  |
| `created_at`                      | When Vantage recorded the alert, often a day or more after the spike                |
| `alerted_at`                      | When a Slack or email notification was processed. Often null                        |
| `status`                          | `active`, `archived` or `ignored`. Alerts are archived automatically after a week   |
| `resources`                       | Names of resources attributed to the anomaly (may be empty)                         |
| `resource_tokens`                 | Tokens for those resources. Can be empty even when `resources` is not               |
| `cost_report_token`               | The Cost Report this anomaly belongs to                                             |

The response omits the spike date. A single-day search establishes it for matching alerts. Otherwise, use Step 3 to find it.

## Step 2: Gather Context (run in parallel)

Call `get-cost-report` with the anomaly's `cost_report_token`. Note its `title`, `filter`, `settings`, `saved_filter_tokens` and `workspace_token`.

```
get-cost-report({ cost_report_token: "<cost_report_token>" })
```

For each entry in `resource_tokens`, call `get-provider-resource`. If only names are available, report those. Resource costs cover a separate period, so use the daily series below to measure the spike. If a resource is unavailable, say so and continue with the report.

```
get-provider-resource({ resource_token: "<prvdr_rsrc_...>", include_cost: true })
```

## Step 3: Get the Daily Trend and Find the Spike

Use `list-costs` directly for reports with nonempty `saved_filter_tokens` and for Segment Reports (the field is absent). A workspace query can miss those filters. For other reports, use `query-costs` to fetch just the affected series.

```
query-costs({
  workspace_token: "<workspace_token from the report>",
  filter: "(<report filter>) AND (costs.provider = '<provider>' AND costs.service = '<service>' AND costs.category = '<category>')",
  start_date: "<created_at date - 14 days>",
  end_date: "<created_at date + 7 days, or today if earlier>",
  date_bin: "day",
  groupings: ["provider", "service", "cost_category"],
  settings_aggregate_by: "cost"
})
```

- Leave out the report filter if it is null, and the category condition if `category` is null.
- Copy the report's `include_credits`, `include_refunds`, `include_discounts`, `include_tax`, `amortize` and `unallocated` settings to the matching `settings_*` arguments. Skip null values. Otherwise the workspace defaults apply and the amounts may not match.
- Read all pages of this query using `pagination.nextPage`.

**Report-scoped alternative.** Use this for saved filters, Segment Reports, or when the workspace query cannot reproduce the alert. Use the same date range as above.

```
list-costs({
  cost_report_token: "<cost_report_token>",
  start_date: "<same start_date>",
  end_date: "<same end_date>",
  date_bin: "day",
  groupings: ["provider", "service", "cost_category"],
  settings_aggregate_by: "cost",
  sort_column: "amount",
  sort_direction: "desc"
})
```

Amount sorting keeps each grouping together, but a grouping can span pages. Follow `pagination.nextPage` until the whole series is collected. If `category` is null, omit `cost_category` from the groupings so the service stays together.

For either tool, keep the matching provider, service and (if present) category. Sum the rows for each date. Match `amount` and the previous day's `previous_amount` together, comparing numbers in the same currency. If the user supplied a date range, include it and the day before. Otherwise widen a narrow query once if needed. If a report has too many pages or you hit a rate limit, say which dates and groups you could verify.

If several dates fit, check a candidate with `list-anomalies` scoped to the report, using that date as both bounds. Confirm the same alert token appears. If the date remains uncertain or the costs have changed, explain the discrepancy. Never infer the spike date from the recording or notification timestamp.

## Step 4: Find What Drove It

Skip this step for Segment Reports or if the spike date is unknown. Otherwise repeat the call that worked in Step 3 for the day before the spike and the day of the spike. Use these groupings.

```
groupings: ["account_id", "region", "cost_subcategory"]
```

If that was `list-costs`, also group by `provider`, `service` and `cost_category` to isolate the series. Check every page for these two days because different accounts can rank far apart.

Compare the two days and find the rows that account for most of the increase. Avoid grouping by `resource_id` because it can return thousands of rows.

## Step 5: Present the Findings

Answer the user’s question first. For a full investigation, include the following details.

1. **What happened** — The provider, service, category and confirmed spike date, with `amount` compared to `previous_amount` and `seven_day_average`. Give percentage changes only for nonzero baselines.
2. **Cost trend** — Daily costs from before the spike to the latest day, and whether costs have returned to the baseline. Today and yesterday may be incomplete, so do not treat a drop on those days as a recovery.
3. **What drove it** — The accounts, regions and subcategories behind the increase, plus any attributed resources with relevant metadata. Distinguish measured changes in spending from hypotheses about their cause.
4. **Report context** — The Cost Report's title and filter, so the user knows what scope the anomaly was detected in.
5. **Console links** — Link to the anomaly and to the Cost Report with `https://console.vantage.sh/go/{token}`. Use another Vantage console host only when established by the user or the connected environment.
