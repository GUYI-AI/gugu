/** A picture for an agent: an MCP image block (the tool registrar turns it into one), said by `label`. */
export interface AppPicture {
  label: string;
  mimeType: 'image/jpeg';
  /** base64 */
  data: string;
}
