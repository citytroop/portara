/** Credentials missing: the caller must supply them; never retried. Matched by `name` in the CLI. */
export class AuthRequiredError extends Error {
  constructor(
    message: string,
    public readonly instructions: string,
  ) {
    super(message)
    this.name = 'AuthRequiredError'
  }
}

/** A request the recipe caused the provider to reject (HTTP 400): exit 3 via the `ConfigError` name. */
export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

/** 429, 5xx or network failure after the SDK's retries: the step marks every item of the call unclassified. */
export class ProviderUnavailableError extends Error {
  constructor(
    message: string,
    public readonly status: number | undefined,
  ) {
    super(message)
    this.name = 'ProviderUnavailableError'
  }
}

/** The model refused the batch: the step marks every item of the call unclassified. */
export class ProviderRefusalError extends Error {
  constructor(public readonly category: string | null) {
    super(`model refused the batch (category: ${category ?? 'unknown'})`)
    this.name = 'ProviderRefusalError'
  }
}
