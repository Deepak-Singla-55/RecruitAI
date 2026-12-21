// Parse untrusted documents outside the HTTP process with a time and heap limit.
const { execFile } = require("node:child_process");
async function extract(buffer, kind) {
  if (kind === "pdf") {
    if (buffer.subarray(0, 5).toString() !== "%PDF-") throw Error();
    const { extractText } = await import("unpdf");
    return (await extractText(new Uint8Array(buffer), { mergePages: true }))
      .text;
  }
  const Zip = require("adm-zip");
  const files = new Zip(buffer).getEntries();
  if (
    files.length > 500 ||
    !files.some((f) => f.entryName === "word/document.xml") ||
    files.reduce((sum, f) => sum + f.header.size, 0) > 16e6
  )
    throw Error();
  return (await require("mammoth").extractRawText({ buffer })).value;
}
if (require.main === module) {
  const chunks = [];
  process.stdin.on("data", (d) => chunks.push(d));
  process.stdin.on("end", async () => {
    try {
      const result = await extract(Buffer.concat(chunks), process.argv[2]);
      process.stdout.write(JSON.stringify(result.replaceAll("\0", "").trim()));
    } catch {
      process.exitCode = 1;
    }
  });
}
module.exports = (file) =>
  new Promise((resolve, reject) => {
    const invalid = () =>
      reject(
        Object.assign(
          Error(
            "Provide a readable PDF or DOCX with selectable text, up to 5 MB.",
          ),
          { status: 422 },
        ),
      );
    const kind = file?.originalname.split(".").pop().toLowerCase();
    if (!["pdf", "docx"].includes(kind)) return invalid();
    const child = execFile(
      process.execPath,
      ["--max-old-space-size=192", __filename, kind],
      {
        timeout: 15000,
        windowsHide: true,
        env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH },
      },
      (err, out) => {
        if (err) return invalid();
        try {
          const text = JSON.parse(out);
          if (!text || text.length > 100000) return invalid();
          resolve({ kind, text });
        } catch {
          invalid();
        }
      },
    );
    child.stdin.on("error", invalid);
    child.stdin.end(file.buffer);
  });
