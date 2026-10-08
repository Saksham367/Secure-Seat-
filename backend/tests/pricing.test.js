const { surgeMultiplier, computePrice } = require('../src/services/pricing');

describe('surgeMultiplier', () => {
    test('no surge up to 50% occupancy', () => {
        expect(surgeMultiplier(0)).toBe(1);
        expect(surgeMultiplier(0.5)).toBe(1);
    });
    test('rises linearly to 1.5x when sold out', () => {
        expect(surgeMultiplier(0.75)).toBeCloseTo(1.25);
        expect(surgeMultiplier(1)).toBeCloseTo(1.5);
    });
    test('clamps out-of-range input', () => {
        expect(surgeMultiplier(-3)).toBe(1);
        expect(surgeMultiplier(7)).toBeCloseTo(1.5);
        expect(surgeMultiplier(NaN)).toBe(1);
    });
});

describe('computePrice', () => {
    test('applies admin factor and surge, rounded to rupees', () => {
        expect(computePrice({ basePrice: 1000, adminFactor: 1, occupancy: 0.2 })).toBe(1000);
        expect(computePrice({ basePrice: 1000, adminFactor: 1.2, occupancy: 0.75 })).toBe(1500);
        expect(computePrice({ basePrice: 999.99, adminFactor: 1, occupancy: 1 })).toBe(1500);
    });
});
