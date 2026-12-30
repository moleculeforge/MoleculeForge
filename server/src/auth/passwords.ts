import { hash, verify } from "@node-rs/argon2";

/** Argon2id with the parameters OWASP recommends (19 MiB, two passes). */
const OPTIONS = { algorithm: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (password: string): Promise<string> => hash(password.normalize("NFKC"), OPTIONS);

/** Checked when no such account exists, so that a wrong name takes as long as a wrong password. */
let decoy: Promise<string> | undefined;
export async function checkPassword(stored: string | null, password: string): Promise<boolean> {
  const reference = stored ?? (await (decoy ??= hash("no account has this password", OPTIONS)));
  const matches = await verify(reference, password.normalize("NFKC"));
  return stored !== null && matches;
}
