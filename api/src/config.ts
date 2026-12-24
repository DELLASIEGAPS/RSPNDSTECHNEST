export function getRequiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`La variable d’environnement ${name} est obligatoire.`);
  }
  return value;
}

export function getAllowedOrigins(): readonly string[] {
  return (process.env.CORS_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}
