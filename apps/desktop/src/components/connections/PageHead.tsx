import type { ReactNode } from 'react';

/** A page's head: its title (with an optional line under it) and one action on the right. Classes: app-conversation.css. */
export function PageHead({ title, sub, action }: { title: string; sub?: ReactNode; action?: ReactNode }) {
  return (
    <div className="ta-page-head">
      <div className="min-w-0">
        <h1 className="ta-page-title">{title}</h1>
        {sub ? <p className="ta-page-sub">{sub}</p> : null}
      </div>
      {action}
    </div>
  );
}
