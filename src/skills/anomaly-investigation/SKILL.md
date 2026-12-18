---
name: anomaly-investigation
description: Investigates cost anomaly alerts to explain why cloud costs spiked. Use when a user asks about a cost anomaly alert, wants to understand a cost spike, or shares an anomaly alert token.
tools: [get-anomaly, get-provider-resource, get-cost-report, list-costs]
---

# Skill: Anomaly Investigation

## Step 1: Fetch the Anomaly

Call `get-anomaly` with the anomaly alert token.

```
get-anomaly({ anomaly_alert_token: "<token>" })
```

Key fields in the response:

| Field               | Description                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| `token`             | Unique identifier for this alert                                                                   |
| `provider`          | Cloud provider (e.g. `aws`, `gcp`, `azure`)                                                        |
| `service`           | The service where the anomaly occurred (e.g. `AmazonEC2`)                                          |
| `category`          | Cost category that drove the anomaly                                                               |
| `amount`            | Current observed cost                                                                              |
| `previous_amount`   | Prior period cost for comparison                                                                   |
| `seven_day_average` | 7-day rolling average (baseline)                                                                   |
| `alerted_at`        | ISO 8601 timestamp when the anomaly was detected — use this as the center of the cost query window |
| `status`            | Alert state (`active`, `archived`, etc.)                                                           |
| `resources`         | Human-readable resource names attributed to the anomaly                                            |
| `resource_tokens`   | Tokens for the resources attributed to the anomaly (may be empty)                                  |
| `cost_report_token` | The Cost Report this anomaly belongs to                                                            |

## Step 2: Gather Supporting Data (run in parallel)

### 2a. Resource details (if applicable)

If `resource_tokens` is a non-empty array, call `get-provider-resource` for each token.

```
get-provider-resource({ resource_token: "<prvdr_rsrc_...>", include_cost: true })
```

Setting `include_cost: true` returns a per-category cost breakdown, which helps pinpoint what changed within the resource.

### 2b. Cost Report metadata

Call `get-cost-report` to retrieve context about the report the anomaly belongs to (title, base filter, groupings, settings).

```
get-cost-report({ cost_report_token: "<cost_report_token>" })
```

Note the report's `title`, any existing `filter`, and its `groupings` — these explain the scope of monitoring the anomaly was detected within.

## Step 3: Query Costs Around the Anomaly

Call `list-costs` with the anomaly's Cost Report token to get daily costs for the seven days before and after the alert.

```
list-costs({
  cost_report_token: "<cost_report_token>",
  start_date: "<alerted_at_date - 7 days>",   // e.g. "2025-02-12"
  end_date:   "<alerted_at_date + 7 days>",   // e.g. "2025-02-26"
  date_bin:   "day",
  groupings:  ["provider", "service"]
})
```

**Important caveats:**

- Derive `start_date` and `end_date` from the anomaly's `alerted_at` field (±7 days).
- While `pagination.hasNextPage` is true, repeat the call with `page` set to `pagination.nextPage`.
- Keep rows matching the anomaly's `provider` and `service`. If only one is available, match on that field. This works for Segment Reports too, since no VQL filter is sent.

## Step 4: Synthesize Findings

Present the anomaly investigation with this structure:

1. **What happened** — Summarize the spike: service, provider, `amount` vs. `previous_amount` and `seven_day_average` (include percentage change). Note the date it was detected from `alerted_at`.
2. **Cost trend** — Show a day-by-day breakdown from the `list-costs` results to illustrate when the spike began and whether it has recovered.
3. **Attributed resources** — If resources were identified via `get-provider-resource`, list them with relevant metadata (instance type, region, account). Include the per-category cost breakdown if available.
4. **Report context** — Note the name of the Cost Report and any base filters applied, so the user understands what scope the anomaly was detected in.
5. **Console links** — Link to the anomaly and the cost report using `https://console.vantage.sh/go/{token}`.
