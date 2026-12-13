/**
 * The mock's slot pictures: fictional keys (32 hex digits, as SPOOLROOM's content-hash keys) and
 * the drawn test images in mock/pictures/<key>.jpg (scripts/gen-mock-pictures.mjs).
 */
export const MOCK_PICTURES = [
  { key: "5e1f0a2b3c4d5e6f708192a3b4c5d6e7", colors: ["#FFFFFF"] },
  { key: "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a49", colors: ["#F2A7C3", "#F6D365", "#8FD3F4"] },
];

export const MOCK_PICTURE_KEY_JADE = MOCK_PICTURES[0].key;
export const MOCK_PICTURE_KEY_MULTI = MOCK_PICTURES[1].key;

export function mockPicture(key) {
  return { key, url: `/api/tv/pictures/${key}` };
}
