export type AttachmentNames = { imageNames?: string[]; fileNames?: string[] };

export function attachmentName(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 120 || /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    throw new Error("Attachment names must be nonempty, at most 120 characters, without control or direction characters");
  }
  return value;
}

export function attachmentNames(message: AttachmentNames, images: readonly string[], files: readonly string[]): AttachmentNames {
  const result: AttachmentNames = {};
  for (const [key, paths] of [["imageNames", images], ["fileNames", files]] as const) {
    const values = message[key];
    if (values === undefined) continue;
    if (!Array.isArray(values) || values.length !== paths.length) throw new Error(`${key} must match the attachment paths`);
    result[key] = values.map(attachmentName);
  }
  return result;
}

// Signature checks only. These do not decode or establish that an image is complete.
export function imageSignatureMatches(body: Buffer, mime: string): boolean {
  if (mime === "image/png") return body.length >= 8 && body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (mime === "image/jpeg") return body.length >= 3 && body[0] === 255 && body[1] === 216 && body[2] === 255;
  if (mime === "image/webp") return body.length >= 12 && body.toString("ascii", 0, 4) === "RIFF" && body.toString("ascii", 8, 12) === "WEBP";
  return false;
}
