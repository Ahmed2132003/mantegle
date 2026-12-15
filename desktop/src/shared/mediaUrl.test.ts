// @vitest-environment node
import { expect, test } from 'vitest';
import { MEDIA_SCHEME, decodeMediaUrl, encodeMediaUrl, fileUrl, mediaUrlFor } from './mediaUrl';

test('file_url_keeps_the_p18b_encoding', () => {
  expect(fileUrl('C:\\a b\\x.mp4')).toBe('file:///C:/a%20b/x.mp4');
  expect(fileUrl('/home/u/a b.mp4')).toBe('file:///home/u/a%20b.mp4');
  expect(fileUrl('\\\\server\\share\\x.mp4')).toBe('file://server/share/x.mp4');
});

test('media_url_carries_a_windows_path_with_spaces_and_hash', () => {
  const url = encodeMediaUrl('C:\\clips\\my clip #2.mp4');
  expect(url).toBe(`${MEDIA_SCHEME}://media/C:/clips/my%20clip%20%232.mp4`);
  expect(decodeMediaUrl(url as string)).toBe('C:/clips/my clip #2.mp4');
});

test('media_url_round_trips_a_posix_path_and_non_ascii_names', () => {
  const path = '/home/u/مشروع/مقطع نهائي.mp4';
  const url = encodeMediaUrl(path);
  expect(url).toContain(`${MEDIA_SCHEME}://media/home/u/`);
  expect(decodeMediaUrl(url as string)).toBe(path);
});

test('media_url_refuses_what_it_cannot_address', () => {
  expect(encodeMediaUrl('')).toBeNull();
  expect(encodeMediaUrl('relative/clip.mp4')).toBeNull();
  expect(encodeMediaUrl('\\\\server\\share\\clip.mp4')).toBeNull();
});

test('decode_media_url_rejects_other_schemes_hosts_and_junk', () => {
  expect(decodeMediaUrl('file:///C:/a.mp4')).toBeNull();
  expect(decodeMediaUrl('https://media/C:/a.mp4')).toBeNull();
  expect(decodeMediaUrl(`${MEDIA_SCHEME}://other/C:/a.mp4`)).toBeNull();
  expect(decodeMediaUrl(`${MEDIA_SCHEME}://media/`)).toBeNull();
  expect(decodeMediaUrl('not a url')).toBeNull();
});

test('http_pages_use_the_media_protocol_and_file_pages_keep_file', () => {
  const path = 'C:\\a b\\x.mp4';
  expect(mediaUrlFor(path, 'http:')).toBe(`${MEDIA_SCHEME}://media/C:/a%20b/x.mp4`);
  expect(mediaUrlFor(path, 'https:')).toBe(`${MEDIA_SCHEME}://media/C:/a%20b/x.mp4`);
  expect(mediaUrlFor(path, 'file:')).toBe('file:///C:/a%20b/x.mp4');
  expect(mediaUrlFor('relative.mp4', 'http:')).toBe('file:///relative.mp4');
});
