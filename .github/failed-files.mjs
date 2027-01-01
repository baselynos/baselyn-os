// A test reporter that writes the name of every test file with a failure, one per line, so checks.yml can run those again.
import { relative } from "node:path";
export default async function* failedFiles(events) {
  const seen = new Set();
  for await (const { type, data } of events) {
    if (type !== "test:fail" || data.todo !== undefined || !data.file) continue;
    const file = relative(process.cwd(), data.file);
    if (!seen.has(file)) { seen.add(file); yield `${file}\n`; }
  }
}
