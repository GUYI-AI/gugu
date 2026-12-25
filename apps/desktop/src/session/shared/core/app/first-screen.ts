/** The built-in examples offered on the first screen (gugu-dev#2945). */
export type ExampleId = 'sales' | 'homepage' | 'vacuums';

/** An example's folder on this computer, and the data file in it, when it has one. */
export type PreparedExample = { folder: string; file: string | null };
