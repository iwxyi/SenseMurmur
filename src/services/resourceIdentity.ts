import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

const digest = (value: string) => bytesToHex(sha256(new TextEncoder().encode(value)));
export const stableResourceId = (source: string) => 'res_' + digest(source);
export const initialVersionId = (key: string) => 'ver_' + digest('version/' + key);
export const legacyResourceId = (key: string) => stableResourceId('file/' + key);
export type FileVersion = { versionId: string; checksum: string; createdAt: number };
