import { StaleWriteException } from './concurrency.errors';
import { assertCollectionVersion, collectionVersion } from './collection-version.util';

/**
 * The fingerprint guard for child lists that have no version column of their own (specs,
 * prices, compat links — TASK-2537). The read sends back `version`; the write sends it as
 * `expectedVersion`, and the list is re-read under an advisory lock and compared.
 */

describe('collectionVersion', () => {
  it('is a lowercase sha256 hex string', () => {
    expect(collectionVersion(['a=1'])).toMatch(/^[a-f0-9]{64}$/);
  });

  it('ignores order, so two reads of an unchanged list agree', () => {
    expect(collectionVersion(['a=1', 'b=2', 'c=3'])).toBe(collectionVersion(['c=3', 'a=1', 'b=2']));
  });

  it('changes when an item changes, appears or disappears', () => {
    const base = collectionVersion(['a=1', 'b=2']);

    expect(collectionVersion(['a=1', 'b=3'])).not.toBe(base);
    expect(collectionVersion(['a=1', 'b=2', 'c=3'])).not.toBe(base);
    expect(collectionVersion(['a=1'])).not.toBe(base);
  });

  it('counts duplicates — the list is a multiset, not a set', () => {
    expect(collectionVersion(['a=1', 'a=1'])).not.toBe(collectionVersion(['a=1']));
  });

  it('cannot be fooled by an item that contains the separator', () => {
    expect(collectionVersion(['a=1\nb=2'])).not.toBe(collectionVersion(['a=1', 'b=2']));
  });

  it('gives the empty list a stable version of its own', () => {
    expect(collectionVersion([])).toBe(collectionVersion([]));
    expect(collectionVersion([])).not.toBe(collectionVersion(['']));
  });

  it('does not reorder the caller’s array', () => {
    const items = ['b', 'a'];
    collectionVersion(items);
    expect(items).toEqual(['b', 'a']);
  });
});

describe('assertCollectionVersion', () => {
  const PRODUCT = 'pppppppp-pppp-4ppp-8ppp-pppppppppppp';

  function makeTx(log: string[]) {
    return {
      $executeRaw: jest.fn().mockImplementation(() => {
        log.push('lock');
        return Promise.resolve(1);
      }),
    };
  }

  it('locks the collection BEFORE reading it, then passes when nothing changed', async () => {
    const log: string[] = [];
    const tx = makeTx(log);
    const items = ['a=1', 'b=2'];
    const readCurrent = jest.fn().mockImplementation(() => {
      log.push('read');
      return Promise.resolve(items);
    });

    await expect(
      assertCollectionVersion(
        tx,
        ['product-specs', PRODUCT],
        readCurrent,
        collectionVersion(items),
      ),
    ).resolves.toBeUndefined();

    expect(log).toEqual(['lock', 'read']);
    expect(readCurrent).toHaveBeenCalledWith(tx);
  });

  it('reuses the reorder lock-key namespace (resource:scope)', async () => {
    const tx = makeTx([]);

    await assertCollectionVersion(
      tx,
      ['product-specs', PRODUCT],
      () => Promise.resolve([]),
      collectionVersion([]),
    );

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.$executeRaw.mock.calls[0][1]).toBe(`product-specs:${PRODUCT}`);
  });

  it('throws StaleWriteException when the list changed since it was loaded', async () => {
    const tx = makeTx([]);

    await expect(
      assertCollectionVersion(
        tx,
        ['product-specs', PRODUCT],
        () => Promise.resolve(['a=1', 'b=CHANGED']),
        collectionVersion(['a=1', 'b=2']),
      ),
    ).rejects.toBeInstanceOf(StaleWriteException);
  });
});
