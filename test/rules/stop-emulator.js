// On Windows, `firebase emulators:exec` leaves the Firestore emulator (a Java process) running
// after the tests, and the next run then fails with "port taken". npm test runs this before and
// after the tests. It stops only the Firestore emulator started for these tests: the one for
// the demo-tasmere project.
import { execFileSync } from 'node:child_process';

if (process.platform === 'win32') {
  const ps = `Get-CimInstance Win32_Process -Filter "Name='java.exe'" |
    Where-Object { $_.CommandLine -like '*cloud-firestore-emulator*' -and $_.CommandLine -like '*--project_id demo-tasmere*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force; "Stopped the leftover Firestore emulator (process $($_.ProcessId))." }`;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' }).trim();
    if (out) console.log(out);
  } catch (e) {
    console.warn(`Couldn't check for a leftover Firestore emulator: ${e.message}`);
  }
}
