import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { powershell } from "../installer-fixtures.mjs";
import { until } from "./wait.mjs";

// Retain native handles, including exited parents. Reuse the installer's actual
// Snapshot and Windows implementations rather than another window enumerator.
export function readMonitorReport(file) {
  try {
    const report = JSON.parse(readFileSync(file, "utf8"));
    if (!Number.isSafeInteger(report?.sequence) || report.sequence < 1 || !Array.isArray(report.rows)
      || !report.rows.every((row) => Number.isSafeInteger(row.pid) && row.pid > 0 && typeof row.ended === "boolean" && Number.isSafeInteger(row.windows) && row.windows >= 0)) return null;
    return report;
  } catch (failure) { if (failure instanceof SyntaxError || failure.code === "ENOENT") return null; throw failure; }
}
// io is for the offline helper tests only: a stand-in process and shorter budgets. The proof itself passes nothing.
export async function startMonitor(root, repo, io = {}) {
  const { spawn: launch = spawn, startMs = 30000, seedMs = 10000, endMs = 20000 } = io;
  const source = readFileSync(join(repo, "build/installer-process.ps1"), "utf8");
  const blocks = [...source.matchAll(/Add-Type @'\r?\n([^]*?)\r?\n'@/g)];
  assert.equal(blocks.length, 1, "native process/window helper FOUND exactly once");
  const script = join(root, "monitor.ps1"), ready = join(root, "monitor-ready"), stop = join(root, "monitor-stop");
  writeFileSync(script, `$ErrorActionPreference='Stop'
Add-Type @'
${blocks[0][1]}
'@
$script:sequence=0; $tracked=@{}; $starts=@{}; $info=@{}; $resolved=@{}; $resolutions=New-Object System.Collections.ArrayList; $started=[DateTime]::UtcNow
function ToMs($t){([DateTimeOffset]$t.ToUniversalTime()).ToUnixTimeMilliseconds()}
# A process that is already gone is the only acceptable open failure; any other failure stops the proof.
function Open-Owned($id){
 try{$p=[Diagnostics.Process]::GetProcessById($id);$null=$p.Handle;return $p}
 catch [ArgumentException]{return $null}
 catch [InvalidOperationException]{return $null}
}
# PowerShell turns a throwing property getter into $null, and an exited process can refuse StartTime: read it inside try, so null means unreadable.
function Get-Start($p){try{return $p.StartTime.ToUniversalTime()}catch{return $null}}
# The seeds file is appended to by the owner and the apps it starts. A plain ReadAllText denies them write access while it reads (sharing violation EBUSY), so read with every share flag.
function Read-Shared($path){$fs=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]'ReadWrite,Delete'));try{$sr=New-Object IO.StreamReader($fs);return $sr.ReadToEnd()}finally{$fs.Dispose()}}
# What the snapshot said about a tracked process (kept so a process that lingers can be named later).
function Note-Row($id,$row){if($row){$info[$id]=@{parent=[int]$row.ParentProcessId;name=[string]$row.Name;path=[string]$row.ExecutablePath}}}
function Resolve-Seed($seed,$how,$detail){$resolved[$seed.key]=$true;$null=$resolutions.Add(@{pid=$seed.pid;at=$seed.at;how=$how;detail=$detail})}
[IO.File]::WriteAllText($env:CC_PROOF_READY,'ready')
function Write-Report($rowsPath,$resPath){
 $report=@(foreach($id in $tracked.Keys){$p=$tracked[$id];$gone=$p.HasExited;$w=@([CCInstallPath]::Windows($id));$n=$info[$id];@{pid=$id;ended=$gone;code=$(if($gone){$p.ExitCode}else{$null});windows=$w.Count;handles=@($w|ForEach-Object{$_.ToInt64()});start=$(if($starts.ContainsKey($id)){ToMs $starts[$id]}else{$null});parent=$(if($n){$n.parent}else{$null});name=$(if($n){$n.name}else{$null});path=$(if($n){$n.path}else{$null})}})
 $script:sequence++; [IO.File]::WriteAllText($rowsPath,(ConvertTo-Json -InputObject @{sequence=$script:sequence;rows=$report} -Depth 6 -Compress))
 [IO.File]::WriteAllText($resPath,(ConvertTo-Json -InputObject @($resolutions) -Compress))
}
try {
while(-not (Test-Path -LiteralPath $env:CC_PROOF_STOP)) {
 # Each seed line is its own identity (pid + the time its owner recorded right after the spawn). A line without its newline is still being written.
 $pending=@(); if(Test-Path -LiteralPath $env:CC_PROOF_SEEDS){$lines=(Read-Shared $env:CC_PROOF_SEEDS).Split([char]10);for($i=0;$i -lt $lines.Length-1;$i++){$line=$lines[$i].Trim();if($line -match '^(\\d+),(\\d+)$' -and -not $resolved.ContainsKey($line)){$pending+=@{pid=[int]$Matches[1];at=[long]$Matches[2];key=$line}}}}
 $rows=@([CCInstallPath]::Snapshot())
 foreach($seed in $pending){
  # The seed was written after the spawn, so the process existed then. Gone now = it ended before the first look at it.
  if(-not ($rows | Where-Object {[int]$_.ProcessId -eq $seed.pid})){Resolve-Seed $seed 'ended-unobserved' 'not running at the first snapshot after its seed';continue}
  $p=Open-Owned $seed.pid
  if(-not $p){Resolve-Seed $seed 'ended-unobserved' 'ended while its handle was being opened';continue}
  $st=Get-Start $p
  if($null -eq $st){if($p.HasExited){Resolve-Seed $seed 'ended-unobserved' 'ended before its start time could be read';$p.Dispose();continue};throw 'Start time of a live owned process is unreadable'}
  $start=ToMs $st
  if($start -gt $seed.at+100){Resolve-Seed $seed 'pid-reused' ('seeded process ended; the number now belongs to an unrelated process started '+$start+' (seed '+$seed.at+'), not adopted');$p.Dispose();continue}
  if($st -lt $started){throw 'Owned PID identity predates proof'}
  if($tracked.ContainsKey($seed.pid)){$p.Dispose()}else{$tracked[$seed.pid]=$p;$starts[$seed.pid]=$st;Note-Row $seed.pid ($rows | Where-Object {[int]$_.ProcessId -eq $seed.pid} | Select-Object -First 1)}
  Resolve-Seed $seed 'retained' ''
 }
 $changed=$true
 while($changed){$changed=$false;foreach($row in $rows){
  $id=[int]$row.ProcessId
  if($tracked.ContainsKey($id)){continue}
  $parent=$tracked[[int]$row.ParentProcessId]
  # The parent's handle keeps its number from being reused, so a row naming it as parent and created after it started is its child.
  $ownedParent=($null -ne $parent) -and $starts.ContainsKey([int]$row.ParentProcessId) -and ($starts[[int]$row.ParentProcessId] -le $row.CreationDate)
  if($ownedParent) {
   $p=Open-Owned $id
   if(-not $p){continue}
   $st=Get-Start $p
   if($null -eq $st){if($p.HasExited){$p.Dispose();continue};throw 'Start time of a live owned process is unreadable'}
   if($st.Ticks -ne $row.CreationDate.ToUniversalTime().Ticks){$p.Dispose();continue}
   if($st -lt $started){throw 'Owned PID identity predates proof'}
   $tracked[$id]=$p;$starts[$id]=$st;Note-Row $id $row;$changed=$true
  }
 }}
 Write-Report $env:CC_PROOF_REPORT $env:CC_PROOF_RESOLVED
 Start-Sleep -Milliseconds 20
}
} finally {
 foreach($p in $tracked.Values){if(-not $p.HasExited){$p.Kill();if(-not $p.WaitForExit(10000)){throw 'Owned process did not end'}}}
 Write-Report $env:CC_PROOF_FINAL $env:CC_PROOF_RESOLVED_FINAL
 foreach($p in $tracked.Values){$p.Dispose()}
}
`);
  const file = (name) => join(root, name), readJson = (name) => { try { return JSON.parse(readFileSync(file(name), "utf8")); } catch (failure) { if (failure instanceof SyntaxError || failure.code === "ENOENT") return []; throw failure; } };
  const child = launch(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
    windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, TEMP: join(root, "temp"), TMP: join(root, "temp"), TMPDIR: join(root, "temp"), CC_PROOF_READY: ready, CC_PROOF_STOP: stop, CC_PROOF_SEEDS: file("seeds"), CC_PROOF_REPORT: file("processes.json"), CC_PROOF_FINAL: file("processes-final.json"), CC_PROOF_RESOLVED: file("seeds-resolved.json"), CC_PROOF_RESOLVED_FINAL: file("seeds-resolved-final.json") },
  });
  let error = "", spawnError;
  child.stderr.on("data", (bytes) => { error += bytes; }); child.once("error", (failure) => { spawnError = failure; });
  const ended = new Promise((done) => { child.once("close", (code) => done(code)); });
  // Complete seed lines only: the last piece of the file may still be mid-write.
  const seedLines = () => existsSync(file("seeds")) ? readFileSync(file("seeds"), "utf8").split("\n").slice(0, -1).map((line) => line.trim()).filter(Boolean) : [];
  const check = () => { if (child.exitCode !== null || spawnError) throw new Error(`native monitor stopped early: ${error || spawnError?.message || "exit " + child.exitCode}`); };
  const finish = async () => {
    let trackingFailure;
    try {
      await until(() => { if (child.exitCode !== null) return true; const done = new Set(readJson("seeds-resolved.json").map((item) => `${item.pid},${item.at}`)); return seedLines().every((line) => done.has(line)); }, "every owned seed resolved (retained, or ended before the first look)", seedMs);
    } catch (failure) { trackingFailure = failure; }
    writeFileSync(stop, "stop");
    await until(() => child.exitCode !== null || spawnError, "native monitor end timeout", endMs);
    assert.equal(await ended, 0, `native monitor failed: ${error}`);
    const final = readMonitorReport(file("processes-final.json"));
    // An empty report is a valid final one (stopped before the first look); the settle wait is what requires rows.
    assert.ok(final, "valid final monitor report");
    const rows = final.rows, resolutions = readJson("seeds-resolved-final.json");
    assert.ok(rows.every((row) => row.ended && row.windows === 0), "no owned process or window remains");
    if (trackingFailure) throw trackingFailure;
    return { rows, resolutions, seeds: seedLines() };
  };
  try { await until(() => existsSync(ready) || child.exitCode !== null || spawnError, "native monitor start timeout", startMs); assert.ok(existsSync(ready), `native monitor startup: ${error}`); }
  catch (failure) { await finish(); throw failure; }
  return { finish, child, check, report() { check(); return readMonitorReport(file("processes.json")); }, rows() { return this.report()?.rows ?? []; } };
}
