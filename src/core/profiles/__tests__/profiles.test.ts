import { getProfile, PROFILES, resolveItemProfile } from '../index';

describe('business profiles', () => {
  it('falls back to general for unknown or empty ids', () => {
    expect(getProfile(undefined).id).toBe('general');
    expect(getProfile('').id).toBe('general');
    expect(getProfile('bakery').id).toBe('general');
  });

  it('resolves known profiles', () => {
    expect(getProfile('manufacturing').modules.production).toBe(true);
    expect(getProfile('retail').modules.dailySales).toBe(true);
  });

  it('keeps scrap rates in a sane range', () => {
    for (const p of Object.values(PROFILES)) {
      expect(p.production.scrapRate).toBeGreaterThanOrEqual(0);
      expect(p.production.scrapRate).toBeLessThan(1);
    }
  });

  it('ships design/machine/assemble profiles', () => {
    expect(getProfile('machining').production.strategy).toBe('make-to-order');
    expect(getProfile('assembly').production.tracking).toBe('serial');
    expect(getProfile('engineer-to-order').production.strategy).toBe('engineer-to-order');
  });

  it('resolves item-class overrides', () => {
    const mfg = getProfile('manufacturing');
    const machined = resolveItemProfile(mfg, 'machined');
    expect(machined.sourcing).toBe('make');
    expect(machined.production.batchMultiple).toBe(1);
    expect(machined.production.capacityHorizonDays).toBe(10);
    expect(resolveItemProfile(mfg, 'purchased').sourcing).toBe('buy');
    expect(resolveItemProfile(getProfile('assembly'), 'machined').sourcing).toBe('buy');
    expect(resolveItemProfile(getProfile('retail')).sourcing).toBe('buy');
    expect(resolveItemProfile(mfg).production).toEqual(mfg.production);
  });
});
