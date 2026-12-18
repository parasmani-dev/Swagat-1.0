import { mkdir, writeFile } from 'node:fs/promises';
import { makeOpenApi } from './index.mjs';

const docs = new URL('../../docs/', import.meta.url);
await mkdir(docs, { recursive: true });
await writeFile(new URL('openapi.json', docs), JSON.stringify(makeOpenApi(), null, 2) + '\n');
