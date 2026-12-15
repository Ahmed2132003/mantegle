// @vitest-environment node
import { Readable } from 'node:stream';
import { expect, test } from 'vitest';
import { encodeMediaUrl } from '../shared/mediaUrl';
import { mediaMime, parseRange, serveMedia } from './mediaResponse';
import type { MediaFile, MediaOpener } from './mediaResponse';

const BYTES = Buffer.from('0123456789abcdef'); // 16 bytes

const opener =
  (file: MediaFile | null): MediaOpener =>
  async () =>
    file;
const open: MediaOpener = opener({
  size: BYTES.length,
  mime: 'video/mp4',
  stream: (start, end) => Readable.from([BYTES.subarray(start, end + 1)]),
});
const URL_OK = encodeMediaUrl('C:\\clips\\a.mp4') as string;

test('range_header_parsing', () => {
  expect(parseRange(null, 16)).toBeNull();
  expect(parseRange('', 16)).toBeNull();
  expect(parseRange('bytes=0-3', 16)).toEqual({ start: 0, end: 3 });
  expect(parseRange('bytes=4-', 16)).toEqual({ start: 4, end: 15 });
  expect(parseRange('bytes=-4', 16)).toEqual({ start: 12, end: 15 });
  expect(parseRange('bytes=0-999', 16)).toEqual({ start: 0, end: 15 });
  expect(parseRange('bytes=16-', 16)).toBe('invalid');
  expect(parseRange('bytes=5-2', 16)).toBe('invalid');
  expect(parseRange('bytes=-0', 16)).toBe('invalid');
  expect(parseRange('items=0-3', 16)).toBe('invalid');
  expect(parseRange('bytes=0-3,8-9', 16)).toBe('invalid');
});

test('mime_by_extension', () => {
  expect(mediaMime('C:\\a.MP4')).toBe('video/mp4');
  expect(mediaMime('/x/y.srt')).toBe('text/plain; charset=utf-8');
  expect(mediaMime('/x/y.unknown')).toBe('application/octet-stream');
});

test('a_whole_file_request_is_a_200_with_its_bytes', async () => {
  const res = await serveMedia(URL_OK, null, open);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe('video/mp4');
  expect(res.headers.get('accept-ranges')).toBe('bytes');
  expect(res.headers.get('content-length')).toBe('16');
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  expect(await res.text()).toBe('0123456789abcdef');
});

test('a_range_request_is_a_206_with_just_that_slice', async () => {
  const res = await serveMedia(URL_OK, 'bytes=4-7', open);
  expect(res.status).toBe(206);
  expect(res.headers.get('content-range')).toBe('bytes 4-7/16');
  expect(res.headers.get('content-length')).toBe('4');
  expect(await res.text()).toBe('4567');
});

test('a_suffix_range_serves_the_tail', async () => {
  const res = await serveMedia(URL_OK, 'bytes=-3', open);
  expect(res.status).toBe(206);
  expect(await res.text()).toBe('def');
});

test('an_impossible_range_is_a_416_with_the_size', async () => {
  const res = await serveMedia(URL_OK, 'bytes=40-50', open);
  expect(res.status).toBe(416);
  expect(res.headers.get('content-range')).toBe('bytes */16');
});

test('a_missing_file_is_a_404_and_a_foreign_url_a_400', async () => {
  expect((await serveMedia(URL_OK, null, opener(null))).status).toBe(404);
  expect((await serveMedia('file:///C:/a.mp4', null, open)).status).toBe(400);
  expect((await serveMedia('nonsense', null, open)).status).toBe(400);
});

test('an_empty_file_is_a_200_with_no_body', async () => {
  const res = await serveMedia(
    URL_OK,
    'bytes=0-0',
    opener({ size: 0, mime: 'video/mp4', stream: () => Readable.from([]) }),
  );
  expect(res.status).toBe(200);
  expect(res.headers.get('content-length')).toBe('0');
});
