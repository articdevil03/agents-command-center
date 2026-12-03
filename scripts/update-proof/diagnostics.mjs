import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { powershell } from "../installer-fixtures.mjs";

// Failure evidence is kept beside the proof's scratch (never inside it, the scratch is removed). It holds file copies and a process listing, never the environment.
export function captureDiagnostics(root, install, label, openRows = []) {
  try {
    const dir = join(dirname(root), `${basename(root)}-diag`, label.replace(/[^\w.-]/g, "_") + "-" + Date.now());
    mkdirSync(dir, { recursive: true });
    for (const [from, to] of [["temp/command-center-setup.log", "setup.log"], ["events.jsonl", "events.jsonl"], ["processes.json", "processes.json"], ["seeds", "seeds"]]) {
      if (existsSync(join(root, from))) copyFileSync(join(root, from), join(dir, to));
    }
    const script = "$r=$env:CC_DIAG_ROOT; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ($r + '*') -or $_.CommandLine -like ('*' + $r + '*') } | Select-Object ProcessId,ParentProcessId,Name,CreationDate,CommandLine | ConvertTo-Json -Compress";
    const listing = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true, timeout: 30000, env: { SystemRoot: process.env.SystemRoot, CC_DIAG_ROOT: root } });
    writeFileSync(join(dir, "processes-under-root.json"), String(listing.stdout || "") + String(listing.stderr || ""));
    // Threads, wait reasons, CPU and loaded modules of every process under the root: tells a hung start from a slow one.
    const detail = "$r=$env:CC_DIAG_ROOT; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like ($r + '*') } | ForEach-Object { $p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if($p){ [pscustomobject]@{pid=$p.Id;cpu=$p.CPU;threads=$p.Threads.Count;handles=$p.HandleCount;responding=$p.Responding;ws=$p.WorkingSet64;modules=@($p.Modules).Count;waits=@($p.Threads | Group-Object WaitReason | ForEach-Object { $_.Name + ':' + $_.Count }) -join ',';states=@($p.Threads | Group-Object ThreadState | ForEach-Object { $_.Name + ':' + $_.Count }) -join ','} } } | ConvertTo-Json -Compress";
    const more = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", detail], { encoding: "utf8", windowsHide: true, timeout: 30000, env: { SystemRoot: process.env.SystemRoot, CC_DIAG_ROOT: root } });
    writeFileSync(join(dir, "process-detail.json"), String(more.stdout || "") + String(more.stderr || ""));
    writeFileSync(join(dir, "install-exists.txt"), String(existsSync(install)));
    // The retained rows that are not finished, and what Windows says about those pids now (still running? which image? any window title?). Numbers only, never the environment.
    const pids = openRows.map((row) => Number(row.pid)).filter(Number.isInteger);
    writeFileSync(join(dir, "not-ended-rows.json"), JSON.stringify(openRows));
    const now = "$ids=@($env:CC_DIAG_PIDS -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ }); $ids | ForEach-Object { $c=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $_) -ErrorAction SilentlyContinue; $p=Get-Process -Id $_ -ErrorAction SilentlyContinue; [pscustomobject]@{pid=$_;running=[bool]$p;parent=$c.ParentProcessId;path=$c.ExecutablePath;created=$c.CreationDate;title=$p.MainWindowTitle;mainWindow=[int64]$p.MainWindowHandle;responding=$p.Responding} } | ConvertTo-Json -Compress";
    const open = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", now], { encoding: "utf8", windowsHide: true, timeout: 30000, env: { SystemRoot: process.env.SystemRoot, CC_DIAG_PIDS: pids.join(",") } });
    writeFileSync(join(dir, "not-ended-now.json"), String(open.stdout || "") + String(open.stderr || ""));
    return dir;
  } catch (error) { return `diagnostics unavailable: ${error.message}`; }
}
