import { parentPort, workerData } from 'node:worker_threads';
import { convertAsrDraft } from '../scripts/convert-asr-dflash.mjs';

parentPort.postMessage(await convertAsrDraft(workerData));
