// What a view shows in demo mode when it has nothing made up to show (a real shell, the streamed browser, files on the
// NAS): a clean placeholder that's fine on a recording. See lib/demo-mode.ts.
export function DemoHidden({ what, why }: { what: string; why?: string }) {
  return (
    <div className="demo-hidden">
      <span className="demo-hz" aria-hidden />
      <div className="display">{what}</div>
      <p>Hidden in demo mode{why ? ` — ${why}` : ""}. Turn demo mode off to use it.</p>
    </div>
  );
}
