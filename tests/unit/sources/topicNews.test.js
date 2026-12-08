import { describe, it, expect, vi, beforeEach } from 'vitest';

const fetchMock = vi.fn();
vi.mock('../../../fetchUtil.js', () => ({ proxyFetch: (...a) => fetchMock(...a) }));

const { fetchTopicItems, matchesTopic, TOPIC_IDS, _resetTopicNewsForTests } = await import('../../../src/sources/topicNews.js');
const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

beforeEach(() => { fetchMock.mockReset(); _resetTopicNewsForTests(); });

describe('topic news', () => {
  it('asks the feed for the topic over its archive, per chain, and caches the answer', async () => {
    fetchMock.mockResolvedValue(res(200, { news: [{ id: 'a' }] }));
    expect(await fetchTopicItems('forum', { topic: 'pqc', chainId: 1 })).toEqual({ items: [{ id: 'a' }], complete: true });
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/news\?topic=pqc&limit=500&chainId=1$/);
    await fetchTopicItems('forum', { topic: 'pqc', chainId: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await fetchTopicItems('news', { topic: 'pqc' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports an answer the feed truncated as incomplete', async () => {
    fetchMock.mockResolvedValueOnce(res(200, { totalMatched: 600, truncated: true, news: [{ id: 'a' }] }));
    expect((await fetchTopicItems('forum', { topic: 'pqc' })).complete).toBe(false);
    fetchMock.mockResolvedValueOnce(res(200, { totalMatched: 2, news: [{ id: 'a' }] }));
    expect((await fetchTopicItems('news', { topic: 'pqc' })).complete).toBe(false);
  });

  it('returns null for a feed without the filter or an unknown topic, and throws when the feed fails', async () => {
    fetchMock.mockResolvedValueOnce(res(400, { error: 'invalid_topic' }));
    expect(await fetchTopicItems('forum', { topic: 'pqc' })).toBeNull();
    expect(await fetchTopicItems('forum', { topic: 'nope' })).toBeNull();
    expect(await fetchTopicItems('nope', { topic: 'pqc' })).toBeNull();
    fetchMock.mockResolvedValueOnce(res(503, {}));
    await expect(fetchTopicItems('news', { topic: 'pqc' })).rejects.toThrow('503');
  });

  it('matches post-quantum titles and summaries locally', () => {
    expect(TOPIC_IDS).toEqual(['pqc']);
    expect(matchesTopic({ title: 'x', summary: 'ML-KEM handshake' }, 'pqc')).toBe(true);
    expect(matchesTopic({ title: 'KyberSwap' }, 'pqc')).toBe(false);
    expect(matchesTopic({ title: 'post-quantum' }, 'other')).toBe(false);
  });
});
