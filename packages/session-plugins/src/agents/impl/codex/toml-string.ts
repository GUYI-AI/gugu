// The strings passed in -c key=value are TOML literals.
export function tomlString(value: string): string {
  return JSON.stringify(value);
}
