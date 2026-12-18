---
name: anomaly-investigation
description: Finds and investigates cost anomaly alerts to explain why cloud costs spiked. Use when a user asks about cost anomalies or a cost spike, shares an anomaly alert token, or wants the anomalies in a Cost Report investigated. Load it before calling list-anomalies or get-anomaly.
tools: [list-anomalies, get-anomaly, get-cost-report, query-costs, list-costs, get-provider-resource]
---

# Skill: Anomaly Investigation

Every step is read-only. Do not change an alert's status unless the user asks.

## Step 1: Fetch the Anomaly

If the user gave an anomaly alert token, call `get-anomaly`.

```
get-anomaly({ anomaly_alert_token: "<token>" })
```

Otherwise call `list-anomalies`, with `cost_report_token` if they named a report. Its `start_date` and `end_date` filter on the day of the spike, so for "yesterday" set both to yesterday's date. Alerts are often recorded one to three days after the spike, so an empty result can mean that recent costs have not been checked yet; say so.

If the user only wants to see the anomalies, list them and stop. To investigate one, choose the alert that fits the request, or the `active` alert with the largest increase over `seven_day_average`, and say which one you chose. Each listed alert has the same fields as `get-anomaly`, so you do not need to fetch it again.

| Field                             | Description                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| `provider`, `service`, `category` | The cost series that spiked. `category` can be null                                 |
| `amount`                          | Cost of that series on the day of the spike                                         |
| `previous_amount`                 | Cost on the day before the spike                                                    |
| `seven_day_average`               | Average daily cost over the seven days before the spike (baseline)                  |
| `created_at`                      | When Vantage recorded the alert, often a day or more after the spike                |
| `alerted_at`                      | When a Slack or email notification was processed, not when costs spiked. Often null |
| `status`                          | `active`, `archived` or `ignored`. Alerts are archived automatically after a week   |
| `resources`                       | Names of resources attributed to the anomaly (may be empty)                         |
| `resource_tokens`                 | Tokens for those resources. Can be empty even when `resources` is not               |
| `cost_report_token`               | The Cost Report this anomaly belongs to                                             |

The response does not include the day of the spike. Neither `created_at` nor `alerted_at` is that day; Step 3 finds it.

## Step 2: Gather Context (run in parallel)

Call `get-cost-report` with the anomaly's `cost_report_token`. Note its `title`, `filter`, `settings`, `saved_filter_tokens` and `workspace_token`.

```
get-cost-report({ cost_report_token: "<cost_report_token>" })
```

For each entry in `resource_tokens`, call `get-provider-resource`. If there are only `resources` names, report the names and do not look them up.

```
get-provider-resource({ resource_token: "<prvdr_rsrc_...>", include_cost: true })
```

## Step 3: Get the Daily Trend and Find the Spike

Call `query-costs` for the anomaly's series only, within the report's scope.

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
- While `pagination.hasNextPage` is true, repeat the call with `page` set to `pagination.nextPage`.

**The day of the spike is the day whose total equals `amount`.** Check that the day before equals `previous_amount`. If no day matches, widen `start_date` to six months before `created_at` once.

**Use `list-costs` instead** if there is still no match, if `saved_filter_tokens` is not empty, or if the report is a Segment Report (it has no `saved_filter_tokens` field). It applies the report's full scope but cannot filter to one series, so it returns many more rows.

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

Keep only the rows for the anomaly's provider, service and category, and add up rows that share a date. Request pages one at a time and stop once you have passed that series.

If nothing matches `amount` there either, the costs may have been revised since the alert. Say that you could not confirm the day of the spike. Do not present `created_at` or `alerted_at` as that day.

## Step 4: Find What Drove It

Skip this step for Segment Reports. Otherwise repeat the call that worked in Step 3 for the day before the spike and the day of the spike, with:

```
groupings: ["account_id", "region", "cost_subcategory"]
```

If that was `list-costs`, put `"service"` and `"cost_category"` first in the groupings so you can pick out the series.

Compare the two days and find the rows that account for most of the increase. Do not group by `resource_id`; it can return thousands of rows.

## Step 5: Present the Findings

Include all five parts:

1. **What happened** — The provider, service, category and day of the spike, with `amount` compared to `previous_amount` and `seven_day_average` (include percentage changes).
2. **Cost trend** — Daily costs from before the spike to the latest day, and whether costs have returned to the baseline. Today and yesterday may be incomplete, so do not treat a drop on those days as a recovery.
3. **What drove it** — The accounts, regions and subcategories behind the increase, plus any attributed resources with relevant metadata. Separate what the data shows from what you infer. Cost data shows where spending rose, not why someone used more.
4. **Report context** — The Cost Report's title and filter, so the user knows what scope the anomaly was detected in.
5. **Console links** — Link to the anomaly and to the Cost Report with `https://console.vantage.sh/go/{token}`. If the user works in a different Vantage console host, use that host instead.
