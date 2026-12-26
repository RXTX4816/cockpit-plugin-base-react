import { replaceFile } from "./replaceFile";

/**
 * Reads a file via the Cockpit file API.
 * Returns `null` if the file does not exist (ENOENT) rather than throwing.
 *
 * @param path      - Absolute path to the file.
 * @param superuser - Optional superuser escalation: `"try"` or `"require"`.
 * @deprecated Use `getHost().readFile` from `@rxtx4816/cockpit-plugin-base-react/host`.
 */
export async function readFile(
  path: string,
  superuser?: "try" | "require",
): Promise<string | null> {
  const content = await cockpit.file(path, superuser ? { superuser } : undefined).read() as string | null;
  return content;
}

/**
 * Writes content to a file via the Cockpit file API, keeping an existing file's owner and permissions.
 *
 * @param path      - Absolute path to the file.
 * @param content   - UTF-8 string content to write.
 * @param superuser - Optional superuser escalation: `"try"` or `"require"`.
 * @deprecated Use `getHost().writeFile` from `@rxtx4816/cockpit-plugin-base-react/host`.
 */
export async function writeFile(
  path: string,
  content: string,
  superuser?: "try" | "require",
): Promise<void> {
  await replaceFile(cockpit.file(path, superuser ? { superuser } : undefined), content);
}
