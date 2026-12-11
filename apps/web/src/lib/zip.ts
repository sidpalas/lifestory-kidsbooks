// Reads a .zip in the browser without a dependency: the central directory names every entry, and each entry is
// inflated with the platform's DecompressionStream only when it's read, from a slice of the file. Stored and deflated
// entries (what macOS, Windows and `zip` write); not ZIP64 (archives or entries over 4 GB) or encryption.

const u16 = (view: DataView, at: number) => view.getUint16(at, true);
const u32 = (view: DataView, at: number) => view.getUint32(at, true);

const bytes = async (blob: Blob, start: number, end: number) =>
  new DataView(await blob.slice(start, end).arrayBuffer());

/** Every file in the zip by its path, each read on demand. Folders and macOS's `__MACOSX/` and `.DS_Store` are left out. */
export async function readZip(zip: Blob): Promise<Map<string, () => Promise<Blob>>> {
  // The end-of-central-directory record is the last 22 bytes, unless a comment (up to 64 KiB) follows it.
  const tailStart = Math.max(0, zip.size - 22 - 0xffff);
  const tail = await bytes(zip, tailStart, zip.size);
  let end = -1;
  for (let at = tail.byteLength - 22; at >= 0; at--) {
    if (u32(tail, at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error("This isn't a zip file.");
  const count = u16(tail, end + 10);
  const size = u32(tail, end + 12);
  const offset = u32(tail, end + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff)
    throw new Error("This zip is too large (ZIP64); zip the story with fewer or smaller files.");
  const directory = await bytes(zip, offset, offset + size);
  const names = new TextDecoder();
  const files = new Map<string, () => Promise<Blob>>();
  for (let at = 0, i = 0; i < count; i++) {
    if (u32(directory, at) !== 0x02014b50) throw new Error("This zip's file list is damaged.");
    const method = u16(directory, at + 10);
    const compressed = u32(directory, at + 20);
    const nameLength = u16(directory, at + 28);
    const local = u32(directory, at + 42);
    const name = names.decode(new Uint8Array(directory.buffer, directory.byteOffset + at + 46, nameLength));
    at += 46 + nameLength + u16(directory, at + 30) + u16(directory, at + 32);
    if (name.endsWith("/") || name.startsWith("__MACOSX/") || name.split("/").pop() === ".DS_Store") continue;
    if (method !== 0 && method !== 8)
      throw new Error(`${name} is compressed in a way this can't read; use a plain zip.`);
    files.set(name, async () => {
      // The local header repeats the name and has its own extra field before the data.
      const header = await bytes(zip, local, local + 30);
      if (u32(header, 0) !== 0x04034b50) throw new Error(`${name} is damaged in the zip.`);
      const start = local + 30 + u16(header, 26) + u16(header, 28);
      const data = zip.slice(start, start + compressed);
      return method === 0
        ? data
        : new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
    });
  }
  return files;
}
