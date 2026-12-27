import { normalizeLoginKey } from './loginKey';

self.onmessage = ({ data }: MessageEvent<{ value: string; password: string }>) => {
  try {
    self.postMessage(normalizeLoginKey(data.value, data.password));
  } catch {
    self.postMessage(null);
  }
};
