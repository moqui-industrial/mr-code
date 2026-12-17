import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export const HEAVY_REGENERABLE_DIRS = new Set([
  "target",
  "node_modules",
  "incremental",
  "deps",
  "execwartmp",
  "mysql-data",
  "mysql-seeded",
  "mysql-clean",
  "mysql-data-clean",
  "mysql-shared",
  "runtime-candidate",
]);

const HEAVY_FILE_SUFFIXES = [".rlib", ".rmeta", ".o", ".a", ".d", "-unsigned.apk"];

const DIRECT_OUTPUT_EXTENSIONS = new Set([
  ".md",
  ".json",
  ".jsonl",
  ".csv",
  ".txt",
  ".patch",
  ".diff",
  ".yaml",
  ".yml",
  ".sql",
  ".log",
]);

const MAX_INLINE_OUTPUT_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_INLINE_BYTES = 32 * 1024 * 1024;

export interface AgentRunOutputItem {
  outputKind: "direct-output" | "deliverable" | "patch" | "manifest";
  relativePath: string;
  contentType: string;
  sha256: string;
  byteSize: number;
  contentText?: string;
  contentLocation?: string;
}

export interface AgentRunRecordPayload {
  runId: string;
  conversationId?: string;
  parentRunId?: string;
  projectId?: string;
  purpose?: string;
  repoUri?: string;
  branchName?: string;
  commitSha?: string;
  reproCommand?: string;
  statusId: string;
  metrics?: Record<string, unknown>;
  outputs: AgentRunOutputItem[];
}

export interface DistillAndDropOptions {
  workspacePath: string;
  runId: string;
  conversationId?: string;
  projectId?: string;
  purpose?: string;
  reproCommand?: string;
  controlPlaneUrl?: string;
  authToken?: string;
  fetchImpl?: typeof fetch;
  dryRun?: boolean;
}

export interface DistillAndDropResult {
  payload: AgentRunRecordPayload;
  uploaded: boolean;
  uploadError?: string;
  droppedPaths: string[];
  bytesFreed: number;
}

export function isHeavyRegenerableDir(name: string): boolean {
  return HEAVY_REGENERABLE_DIRS.has(name.toLowerCase());
}

export function isHeavyRegenerableFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("binlog.") || lower === "input.apk" || lower === "ibdata1") {
    return true;
  }
  return HEAVY_FILE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

export function isDirectOutputFile(relativePath: string): boolean {
  const ext = NodePath.extname(relativePath).toLowerCase();
  return DIRECT_OUTPUT_EXTENSIONS.has(ext);
}

function contentTypeFor(relativePath: string): string {
  switch (NodePath.extname(relativePath).toLowerCase()) {
    case ".md":
      return "text/markdown";
    case ".json":
    case ".jsonl":
      return "application/json";
    case ".csv":
      return "text/csv";
    case ".patch":
    case ".diff":
      return "text/x-diff";
    case ".yaml":
    case ".yml":
      return "application/yaml";
    default:
      return "text/plain";
  }
}

async function gitQuiet(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFile("git", ["-C", cwd, ...args], {
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const trimmed = stdout.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

async function dirSizeBytes(targetPath: string): Promise<number> {
  let total = 0;
  const stack = [targetPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let stat;
    try {
      stat = await NodeFSP.lstat(current);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isFile()) {
      total += stat.size;
      continue;
    }
    if (stat.isDirectory()) {
      let entries;
      try {
        entries = await NodeFSP.readdir(current);
      } catch {
        continue;
      }
      for (const entry of entries) {
        stack.push(NodePath.join(current, entry));
      }
    }
  }
  return total;
}

function sha256Text(text: string): string {
  return NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex");
}

/** Distills direct outputs to mr-moqui and drops verified heavy regenerable paths on settle. */
export async function distillAndDropWorkspace(
  options: DistillAndDropOptions,
): Promise<DistillAndDropResult> {
  const root = NodePath.resolve(options.workspacePath);
  const [repoUri, branchName, commitSha, dirtyDiff] = await Promise.all([
    gitQuiet(root, ["config", "--get", "remote.origin.url"]),
    gitQuiet(root, ["rev-parse", "--abbrev-ref", "HEAD"]),
    gitQuiet(root, ["rev-parse", "HEAD"]),
    gitQuiet(root, ["diff", "HEAD"]),
  ]);

  const outputs: AgentRunOutputItem[] = [];
  const seenSha = new Set<string>();
  const heavyDirsToDrop: string[] = [];
  const heavyFilesToDrop: string[] = [];
  let inlineBytes = 0;

  if (dirtyDiff) {
    const sha = sha256Text(dirtyDiff);
    seenSha.add(sha);
    outputs.push({
      outputKind: "patch",
      relativePath: "uncommitted.patch",
      contentType: "text/x-diff",
      sha256: sha,
      byteSize: Buffer.byteLength(dirtyDiff, "utf8"),
      contentText: dirtyDiff,
    });
    inlineBytes += Buffer.byteLength(dirtyDiff, "utf8");
  }

  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await NodeFSP.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const fullPath = NodePath.join(dir, entry.name);
      const relPath = NodePath.relative(root, fullPath).replaceAll("\\", "/");
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (isHeavyRegenerableDir(entry.name)) {
          // Only drop a directory named "target" when it looks like a build output dir or contains no direct outputs at top level.
          if (entry.name.toLowerCase() === "target") {
            let subEntries: string[] = [];
            try {
              subEntries = await NodeFSP.readdir(fullPath);
            } catch {
              subEntries = [];
            }
            const hasDirectTopFiles = subEntries.some((sub) => isDirectOutputFile(sub));
            if (hasDirectTopFiles) {
              await walk(fullPath);
              continue;
            }
          }
          heavyDirsToDrop.push(fullPath);
          continue;
        }
        await walk(fullPath);
      } else if (entry.isFile()) {
        if (isHeavyRegenerableFile(entry.name)) {
          heavyFilesToDrop.push(fullPath);
          continue;
        }
        if (!isDirectOutputFile(relPath)) continue;
        let stat;
        try {
          stat = await NodeFSP.stat(fullPath);
        } catch {
          continue;
        }
        if (stat.size === 0 || stat.size > MAX_INLINE_OUTPUT_BYTES) continue;
        if (inlineBytes + stat.size > MAX_TOTAL_INLINE_BYTES) continue;
        try {
          const text = await NodeFSP.readFile(fullPath, "utf8");
          const sha = sha256Text(text);
          if (seenSha.has(sha)) continue;
          seenSha.add(sha);
          inlineBytes += stat.size;
          outputs.push({
            outputKind: "direct-output",
            relativePath: relPath,
            contentType: contentTypeFor(relPath),
            sha256: sha,
            byteSize: stat.size,
            contentText: text,
          });
        } catch {
          // Skip unreadable files.
        }
      }
    }
  };

  await walk(root);

  const payload: AgentRunRecordPayload = {
    runId: options.runId,
    ...(options.conversationId ? { conversationId: options.conversationId } : {}),
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.purpose ? { purpose: options.purpose } : {}),
    ...(repoUri ? { repoUri } : {}),
    ...(branchName ? { branchName } : {}),
    ...(commitSha ? { commitSha } : {}),
    ...(options.reproCommand ? { reproCommand: options.reproCommand } : {}),
    statusId: "settled",
    metrics: {
      directOutputCount: outputs.length,
      heavyDirsFound: heavyDirsToDrop.length,
      heavyFilesFound: heavyFilesToDrop.length,
    },
    outputs,
  };

  let uploaded = false;
  let uploadError: string | undefined;
  const fetchImpl = options.fetchImpl ?? fetch;

  if (options.controlPlaneUrl) {
    const endpoint = `${options.controlPlaneUrl.replace(/\/+$/, "")}/rest/s1/moqui/code/recordAgentRun`;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (options.authToken) {
      headers["authorization"] = `Bearer ${options.authToken}`;
    }
    try {
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({ run: payload }),
      });
      if (res.ok) {
        uploaded = true;
      } else {
        uploadError = `recordAgentRun returned HTTP ${res.status}`;
      }
    } catch (err) {
      uploadError = err instanceof Error ? err.message : String(err);
    }
  }

  const droppedPaths: string[] = [];
  let bytesFreed = 0;

  if (!options.dryRun) {
    for (const dirPath of heavyDirsToDrop) {
      bytesFreed += await dirSizeBytes(dirPath);
      await NodeFSP.rm(dirPath, { recursive: true, force: true });
      droppedPaths.push(NodePath.relative(root, dirPath).replaceAll("\\", "/"));
    }
    for (const filePath of heavyFilesToDrop) {
      try {
        const stat = await NodeFSP.stat(filePath);
        bytesFreed += stat.size;
      } catch {
        // Ignore already-deleted file.
      }
      await NodeFSP.rm(filePath, { force: true });
      droppedPaths.push(NodePath.relative(root, filePath).replaceAll("\\", "/"));
    }
  }

  return {
    payload,
    uploaded,
    ...(uploadError ? { uploadError } : {}),
    droppedPaths,
    bytesFreed,
  };
}
