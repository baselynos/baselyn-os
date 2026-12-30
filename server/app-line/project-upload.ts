// File a finalized upload into a local project through a pinned directory descriptor. The published name is
// assigned by an exclusive hard link on the destination filesystem, even when the uploads spool is elsewhere.
import { constants, closeSync } from "node:fs";
import { copyFile, lstat, open, readlink, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import * as collab from "../project-collab.ts";
import { openFolderNoFollow } from "../files.ts";
import { boundProject, type Project } from "../projects.ts";
import { fenceOf } from "./fence.ts";
import { kindOfName } from "./files.ts";
import { PROJECT_BATCH_MAX, PROJECT_FILE_MAX, projectUploadName } from "./project-upload-rules.ts";
import { fail } from "./shared.ts";
import { projectUploadOffer } from "./project-upload-offer.ts";
import { publishProjectFile } from "./project-write.ts";
import { uploads } from "./upload-store.ts";

export type ProjectFolder = { dir: string[]; mode: "folder" | "photos" | "notes" };
const active = new Set<string>();
let batches = 0;
export async function projectFolderPath(p: Project, parts: string[]) {
  const [root, fence] = await Promise.all([realpath(p.root).catch(() => null), fenceOf(p.path, "projects")]);
  if (!root || !fence || fence.real !== join(root, p.folder)) return null;
  return fence.folder(parts);
}

export async function withProjectUploadFolder<T>(p: Project, parts: string[], fn: (at: (name: string) => string, check: () => Promise<void>) => Promise<T>) {
  const dir = await projectFolderPath(p, parts);
  if (!dir) fail("not-found", "That folder isn't available. Open the project on your OS and check its folders.");
  const fd = openFolderNoFollow(dir);
  const base = `/proc/self/fd/${fd}`;
  const check = async () => {
    if (await readlink(base) !== dir || await realpath(join(p.path, ...parts)).catch(() => null) !== dir)
      fail("not-found", "That folder moved while the files were being added.");
  };
  try {
    await check();
    return await fn((name) => join(base, name), check);
  } finally { closeSync(fd); }
}

function ready(p: Project, gate: () => void) {
  gate();
  if (!boundProject(p.id, p.path)) fail("not-found", "That project moved. Open it again.");
}

export async function fileProjectUploads(p: Project, device: string, ids: string[], folder: ProjectFolder, by: string,
  gate: () => void, saved: (id: string, rel: string, version: string) => void) {
  if (batches >= 2 || ids.some((id) => active.has(id))) fail("busy", "Files are already being added. Try again in a moment.");
  const target = JSON.stringify([p.path, folder.dir, folder.mode]);
  const pending = ids.map((id) => {
    const file = uploads.file(device, id, "project"), receipt = uploads.projectPlacement(device, id);
    if (file.projectOffer !== projectUploadOffer(p.path, folder.mode === "folder" ? folder.dir : null))
      fail("failed", "Open the project folder and send the file again.");
    if (receipt && receipt.target !== target) fail("failed", "That upload belongs to a different project folder.");
    const name = projectUploadName(file.name);
    if (file.size > PROJECT_FILE_MAX) fail("too-big", "Project files can be up to 2 GB each.");
    if (folder.mode === "photos" && kindOfName(name) !== "picture") fail("failed", "Choose pictures for the project's photos.");
    return { id, file, name, receipt };
  });
  if (pending.reduce((sum, item) => sum + item.file.size, 0) > PROJECT_BATCH_MAX) fail("too-big", "Add up to 8 GB at a time.");
  batches++;
  for (const id of ids) active.add(id);
  try {
    await withProjectUploadFolder(p, folder.dir, async (at, check) => {
      for (const { id, file, name, receipt } of pending) {
        const placed = await publishProjectFile(at, check, name, receipt, (record) => {
          uploads.projectPlacement(device, id, { target, ...record });
        }, async (staged) => {
          const from = await lstat(file.abs);
          if (!from.isFile() || from.nlink !== 1 || from.size !== file.size) fail("failed", "This upload changed. Send it again.");
          await copyFile(file.abs, staged, constants.COPYFILE_EXCL);
          const synced = await open(staged, constants.O_RDONLY | constants.O_NOFOLLOW);
          try { await synced.sync(); } finally { await synced.close(); }
        }, () => ready(p, gate));
        if (!receipt?.done) collab.shelfLine(p, by, `${by} added “${basename(placed.name)}” from the phone`);
        saved(id, [...folder.dir, placed.name].join("/"), placed.version);
      }
    });
  } finally {
    batches--;
    for (const id of ids) active.delete(id);
  }
}
