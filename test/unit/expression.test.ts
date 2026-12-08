import { describe, expect, it } from 'vitest';
import { compile, ExpressionError } from '../../src/platform/shared/expression/expression';

const run = (src: string, ctx: Record<string, unknown> = {}) => compile(src).evaluate(ctx);

describe('safe expression language', () => {
  it('evaluates the brief example', () => {
    const e = compile("amount > 5000 and dept == 'X'");
    expect(e.test({ amount: 6000, dept: 'X' })).toBe(true);
    expect(e.test({ amount: 4000, dept: 'X' })).toBe(false);
    expect(e.test({ amount: 6000, dept: 'Y' })).toBe(false);
    expect([...e.fields].sort()).toEqual(['amount', 'dept']);
  });

  it('supports arithmetic, precedence, lists, in / not in, functions and nested fields', () => {
    expect(run('1 + 2 * 3')).toBe(7);
    expect(run('(1 + 2) * 3')).toBe(9);
    expect(run('-2 + 5 % 3')).toBe(0);
    expect(run("dept in ['A', 'B']", { dept: 'B' })).toBe(true);
    expect(run("dept not in ['A', 'B']", { dept: 'C' })).toBe(true);
    expect(run("lower(name) == 'ali'", { name: 'ALI' })).toBe(true);
    expect(run('len(items) >= 2', { items: [1, 2] })).toBe(true);
    expect(run("contains(tags, 'urgent')", { tags: ['x', 'urgent'] })).toBe(true);
    expect(run('requester.grade > 10', { requester: { grade: 12 } })).toBe(true);
    expect(run('not empty(reason)', { reason: 'x' })).toBe(true);
    expect(run('missing == null')).toBe(true);
    expect(run('missing > 5')).toBe(false);
  });

  it('short-circuits and/or', () => {
    expect(run('false and 1 / 0 > 1')).toBe(false);
    expect(run('true or 1 / 0 > 1')).toBe(true);
  });

  it('cannot reach prototypes, globals or code', () => {
    expect(() => compile('constructor')).toThrow(ExpressionError);
    expect(() => compile('a.__proto__')).toThrow(ExpressionError);
    expect(() => compile('a.constructor.constructor')).toThrow(ExpressionError);
    expect(() => compile("eval('1')")).toThrow(/Unknown function/);
    expect(() => compile('process.exit(1)')).toThrow(ExpressionError);
    expect(() => compile('a; b')).toThrow(ExpressionError);
    expect(() => compile('a = 1')).toThrow(ExpressionError);
    expect(() => compile('`x`')).toThrow(ExpressionError);
    expect(() => compile('a => a')).toThrow(ExpressionError);
    // Inherited properties are invisible: only own properties resolve.
    expect(run('toString == null', {})).toBe(true);
    expect(run('x.length == null', { x: 'abc' })).toBe(true);
  });

  it('rejects type errors and division by zero at evaluation', () => {
    expect(() => run("1 < 'a'")).toThrow(/compares two numbers or two strings/);
    expect(() => run('1 / 0')).toThrow(/Division by zero/);
    expect(() => run("'a' - 1")).toThrow(/needs numbers/);
  });

  it('bounds size and nesting', () => {
    expect(() => compile('('.repeat(100) + '1' + ')'.repeat(100))).toThrow(/nested too deeply/);
    expect(() => compile(Array.from({ length: 300 }, () => '1').join(' + '))).toThrow(/too large/);
    expect(() => compile('a'.repeat(3000))).toThrow(/too long/);
    expect(() => compile('')).toThrow(/empty/);
  });

  it('reports syntax errors with a position', () => {
    expect(() => compile("amount > 'x")).toThrow(/Unterminated string at position 9/);
    expect(() => compile('amount >')).toThrow(ExpressionError);
    expect(() => compile('len(a, b)')).toThrow(/takes 1 argument/);
  });
});
