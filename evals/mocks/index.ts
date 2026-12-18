import type { MockAccount } from "../_lib/mockAccount";
import { createAnomaliesAccount } from "./anomalies/account";

/**
 * Creates a fresh account for each run. Workflow cases name an account instead of embedding its
 * data, which keeps result JSON small.
 */
export const MOCK_ACCOUNTS: Record<string, () => MockAccount> = { anomalies: createAnomaliesAccount };
