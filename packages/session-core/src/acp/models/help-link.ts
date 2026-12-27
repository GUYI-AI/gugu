import z from 'zod';

/** A page where the person can lift what stopped a request, named in the words of whoever refused it. */
export const helpLinkSchema = z.object({ label: z.string(), url: z.string() });
export type HelpLink = z.infer<typeof helpLinkSchema>;
