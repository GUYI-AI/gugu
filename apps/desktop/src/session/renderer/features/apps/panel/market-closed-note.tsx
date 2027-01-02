/** Where an install button was, for an account that installs from its own shelf only (`useMarketClosed`). */
export const MarketClosedNote = ({ text }: { text: string }) =>
  <p className="text-sm text-foreground-muted" role="note" data-testid="market-closed">{text}</p>;
