export function PlannedPage({ label, iteration, plan }: { label: string; iteration: number | null; plan: string }): JSX.Element {
  return (
    <>
      <h1>{label}</h1>
      <p className="sub">{iteration ? `Not built yet. This page arrives in iteration ${iteration}.` : ''}</p>
      <div className="card"><div className="bd">{plan}</div></div>
    </>
  );
}
