/** The environment of the process at its start, before Mage loads `.env` or `env` from `mage.json`. */
export const startEnv: NodeJS.ProcessEnv = { ...process.env };
