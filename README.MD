## Trunk-Based Development Demo

This repository demonstrates **trunk-based development**:
- Short-lived branches
- Frequent small merges into `main`
- Feature flags for incomplete work


## Feature Flags Example

We use feature flags so incomplete features can be safely merged into `main`.

### New Checkout Flow
**Status:** Disabled (`FEATURE_NEW_CHECKOUT = false`)

```text
// This feature is currently behind a flag
if (FEATURE_NEW_CHECKOUT) {
  // New checkout experience (still incomplete)
}