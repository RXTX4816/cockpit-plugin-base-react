type OpenFile = ReturnType<typeof cockpit.file>;

/** What `read()` really returns: its `then` also passes the tag of the version that was read. */
interface TaggedRead {
  then(ok: (content: string | null, tag?: string) => void, failed: (e: unknown) => void): unknown;
}

/**
 * Replaces a file's content without changing its owner or permissions.
 *
 * Cockpit writes a new file and moves it into place. It copies the old file's owner and mode only
 * when it is given the tag of the version being replaced; without one, a private file would become
 * readable by every user. The tag of a missing file makes the write fail if the file appears in
 * the meantime.
 */
export async function replaceFile(file: OpenFile, content: string): Promise<void> {
  // `await` would drop the tag, which is a second argument.
  const tag = await new Promise<string | undefined>((resolve, reject) => {
    (file.read() as TaggedRead).then((_content, current) => resolve(current), reject);
  });
  await file.replace(content, tag);
}
