/** Set by `dependency-managers.ts`, which many modules here are reached from; asked through here, it closes no import cycle. */
let read: () => string[] | null = () => null;
export const answerInstalledOfferedAgents = (answer: () => string[] | null): void => { read = answer; };

/** The agents people can pick that are on this computer, as found by now; null until the first look has finished. */
export const installedOfferedAgents = (): string[] | null => read();
