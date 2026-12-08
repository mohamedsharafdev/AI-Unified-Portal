/**
 * Safe expression language for conditions in approval matrices, workflows and
 * forms, e.g.  amount > 5000 and dept == 'X'
 *
 * Hand-written parser and tree-walking evaluator: no eval, no Function, no
 * access to prototypes or globals. Identifiers resolve only to own properties
 * of the context object. Size and depth are bounded.
 *
 * Grammar
 *   expr    := or
 *   or      := and ('or' and)*
 *   and     := not ('and' not)*
 *   not     := 'not' not | cmp
 *   cmp     := add (('=='|'!='|'<'|'<='|'>'|'>='|'in'|'not' 'in') add)?
 *   add     := mul (('+'|'-') mul)*
 *   mul     := unary (('*'|'/'|'%') unary)*
 *   unary   := '-' unary | primary
 *   primary := NUMBER | STRING | 'true' | 'false' | 'null' | '(' expr ')'
 *            | '[' (expr (',' expr)*)? ']' | IDENT ('(' args ')' | ('.' IDENT)*)
 */

export type Value = number | string | boolean | null | Value[];

export type Node =
  | { kind: 'lit'; value: Value }
  | { kind: 'ref'; path: string[] }
  | { kind: 'list'; items: Node[] }
  | { kind: 'unary'; op: 'not' | 'neg'; arg: Node }
  | { kind: 'binary'; op: BinaryOp; left: Node; right: Node }
  | { kind: 'call'; fn: FunctionName; args: Node[] };

type BinaryOp = 'or' | 'and' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'in' | 'not in' | '+' | '-' | '*' | '/' | '%';

const FUNCTIONS = {
  len: 1,
  lower: 1,
  upper: 1,
  contains: 2,
  startsWith: 2,
  empty: 1,
  abs: 1,
} as const;
type FunctionName = keyof typeof FUNCTIONS;

export class ExpressionError extends Error {
  constructor(
    message: string,
    readonly position?: number,
  ) {
    super(position === undefined ? message : `${message} at position ${position}`);
    this.name = 'ExpressionError';
  }
}

export const LIMITS = { maxLength: 2000, maxDepth: 40, maxNodes: 400 } as const;

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

type Token =
  | { t: 'num'; v: number; p: number }
  | { t: 'str'; v: string; p: number }
  | { t: 'id'; v: string; p: number }
  | { t: 'op'; v: string; p: number }
  | { t: 'eof'; p: number };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)/.exec(src.slice(i))!;
      out.push({ t: 'num', v: Number(m[0]), p: i });
      i += m[0].length;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const n = src[j + 1]!;
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
        } else {
          s += src[j];
          j++;
        }
      }
      if (j >= src.length) throw new ExpressionError('Unterminated string', i);
      out.push({ t: 'str', v: s, p: i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0], p: i });
      i += m[0].length;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['==', '!=', '<=', '>='].includes(two)) {
      out.push({ t: 'op', v: two, p: i });
      i += 2;
      continue;
    }
    if ('<>+-*/%().,[]'.includes(c)) {
      out.push({ t: 'op', v: c, p: i });
      i++;
      continue;
    }
    throw new ExpressionError(`Unexpected character '${c}'`, i);
  }
  out.push({ t: 'eof', p: src.length });
  return out;
}

class Parser {
  private i = 0;
  private nodes = 0;
  private depth = 0;

  constructor(private readonly toks: Token[]) {}

  parse(): Node {
    const n = this.or();
    if (this.peek().t !== 'eof') throw new ExpressionError('Unexpected input', this.peek().p);
    return n;
  }

  private peek(): Token {
    return this.toks[this.i]!;
  }
  private next(): Token {
    return this.toks[this.i++]!;
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === 'op' && t.v === v;
  }
  private isWord(v: string): boolean {
    const t = this.peek();
    return t.t === 'id' && t.v === v;
  }
  private expectOp(v: string): void {
    if (!this.isOp(v)) throw new ExpressionError(`Expected '${v}'`, this.peek().p);
    this.i++;
  }
  private node<T extends Node>(n: T): T {
    if (++this.nodes > LIMITS.maxNodes) throw new ExpressionError('Expression is too large');
    return n;
  }
  private enter<T>(fn: () => T): T {
    if (++this.depth > LIMITS.maxDepth) throw new ExpressionError('Expression is nested too deeply');
    try {
      return fn();
    } finally {
      this.depth--;
    }
  }

  private or(): Node {
    return this.enter(() => {
      let left = this.and();
      while (this.isWord('or')) {
        this.i++;
        left = this.node({ kind: 'binary', op: 'or', left, right: this.and() });
      }
      return left;
    });
  }
  private and(): Node {
    let left = this.not();
    while (this.isWord('and')) {
      this.i++;
      left = this.node({ kind: 'binary', op: 'and', left, right: this.not() });
    }
    return left;
  }
  private not(): Node {
    if (this.isWord('not') && !(this.toks[this.i + 1]?.t === 'id' && (this.toks[this.i + 1] as { v: string }).v === 'in')) {
      this.i++;
      return this.enter(() => this.node({ kind: 'unary', op: 'not', arg: this.not() }));
    }
    return this.cmp();
  }
  private cmp(): Node {
    const left = this.add();
    const t = this.peek();
    if (t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) {
      this.i++;
      return this.node({ kind: 'binary', op: t.v as BinaryOp, left, right: this.add() });
    }
    if (this.isWord('in')) {
      this.i++;
      return this.node({ kind: 'binary', op: 'in', left, right: this.add() });
    }
    if (this.isWord('not') && this.toks[this.i + 1]?.t === 'id' && (this.toks[this.i + 1] as { v: string }).v === 'in') {
      this.i += 2;
      return this.node({ kind: 'binary', op: 'not in', left, right: this.add() });
    }
    return left;
  }
  private add(): Node {
    let left = this.mul();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.next() as { v: string };
      left = this.node({ kind: 'binary', op: op.v as BinaryOp, left, right: this.mul() });
    }
    return left;
  }
  private mul(): Node {
    let left = this.unary();
    while (this.isOp('*') || this.isOp('/') || this.isOp('%')) {
      const op = this.next() as { v: string };
      left = this.node({ kind: 'binary', op: op.v as BinaryOp, left, right: this.unary() });
    }
    return left;
  }
  private unary(): Node {
    if (this.isOp('-')) {
      this.i++;
      return this.enter(() => this.node({ kind: 'unary', op: 'neg', arg: this.unary() }));
    }
    return this.primary();
  }
  private primary(): Node {
    const t = this.next();
    if (t.t === 'num') return this.node({ kind: 'lit', value: t.v });
    if (t.t === 'str') return this.node({ kind: 'lit', value: t.v });
    if (t.t === 'op' && t.v === '(') {
      const n = this.enter(() => this.or());
      this.expectOp(')');
      return n;
    }
    if (t.t === 'op' && t.v === '[') {
      const items: Node[] = [];
      if (!this.isOp(']')) {
        do items.push(this.enter(() => this.or()));
        while (this.isOp(',') && this.next());
      }
      this.expectOp(']');
      return this.node({ kind: 'list', items });
    }
    if (t.t === 'id') {
      if (t.v === 'true') return this.node({ kind: 'lit', value: true });
      if (t.v === 'false') return this.node({ kind: 'lit', value: false });
      if (t.v === 'null') return this.node({ kind: 'lit', value: null });
      if (['and', 'or', 'not', 'in'].includes(t.v)) throw new ExpressionError(`Unexpected keyword '${t.v}'`, t.p);
      if (this.isOp('(')) {
        if (!Object.hasOwn(FUNCTIONS, t.v)) throw new ExpressionError(`Unknown function '${t.v}'`, t.p);
        this.i++;
        const args: Node[] = [];
        if (!this.isOp(')')) {
          do args.push(this.enter(() => this.or()));
          while (this.isOp(',') && this.next());
        }
        this.expectOp(')');
        const fn = t.v as FunctionName;
        if (args.length !== FUNCTIONS[fn]) throw new ExpressionError(`${fn}() takes ${FUNCTIONS[fn]} argument(s)`, t.p);
        return this.node({ kind: 'call', fn, args });
      }
      const path = [t.v];
      while (this.isOp('.')) {
        this.i++;
        const seg = this.next();
        if (seg.t !== 'id') throw new ExpressionError('Expected a field name after "."', seg.p);
        path.push(seg.v);
      }
      for (const seg of path) {
        if (FORBIDDEN_SEGMENTS.has(seg)) throw new ExpressionError(`'${seg}' is not allowed`, t.p);
      }
      return this.node({ kind: 'ref', path });
    }
    throw new ExpressionError('Unexpected token', t.p);
  }
}

export interface CompiledExpression {
  readonly source: string;
  readonly ast: Node;
  /** Top-level field names the expression reads (for "deleted field in use" validation). */
  readonly fields: ReadonlySet<string>;
  evaluate(context: Readonly<Record<string, unknown>>): Value;
  test(context: Readonly<Record<string, unknown>>): boolean;
}

export function compile(source: string): CompiledExpression {
  if (typeof source !== 'string' || source.trim() === '') throw new ExpressionError('Expression is empty');
  if (source.length > LIMITS.maxLength) throw new ExpressionError('Expression is too long');
  const ast = new Parser(tokenize(source)).parse();
  const fields = new Set<string>();
  const collect = (n: Node): void => {
    switch (n.kind) {
      case 'ref':
        fields.add(n.path[0]!);
        break;
      case 'list':
        n.items.forEach(collect);
        break;
      case 'unary':
        collect(n.arg);
        break;
      case 'binary':
        collect(n.left);
        collect(n.right);
        break;
      case 'call':
        n.args.forEach(collect);
        break;
      default:
        break;
    }
  };
  collect(ast);
  return {
    source,
    ast,
    fields,
    evaluate: (ctx) => evaluate(ast, ctx),
    test: (ctx) => truthy(evaluate(ast, ctx)),
  };
}

export function truthy(v: Value): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return v !== null && v !== false && v !== 0 && v !== '';
}

function toValue(v: unknown): Value {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map(toValue);
  if (v instanceof Date) return v.toISOString();
  return null; // objects are not values; reach into them with a.b paths
}

function resolve(path: string[], ctx: Readonly<Record<string, unknown>>): Value {
  let cur: unknown = ctx;
  for (const seg of path) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur) || !Object.hasOwn(cur, seg)) return null;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return toValue(cur);
}

function num(v: Value, op: string): number {
  if (typeof v !== 'number') throw new ExpressionError(`Operator ${op} needs numbers`);
  return v;
}

function equals(a: Value, b: Value): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => equals(x, b[i]!));
  }
  return a === b;
}

function compare(op: string, a: Value, b: Value): boolean {
  if (a === null || b === null) return false;
  if (typeof a !== typeof b || (typeof a !== 'number' && typeof a !== 'string')) {
    throw new ExpressionError(`Operator ${op} compares two numbers or two strings`);
  }
  switch (op) {
    case '<':
      return a < b;
    case '<=':
      return a <= b;
    case '>':
      return a > b;
    default:
      return a >= b;
  }
}

function evaluate(n: Node, ctx: Readonly<Record<string, unknown>>): Value {
  switch (n.kind) {
    case 'lit':
      return n.value;
    case 'ref':
      return resolve(n.path, ctx);
    case 'list':
      return n.items.map((i) => evaluate(i, ctx));
    case 'unary': {
      const v = evaluate(n.arg, ctx);
      return n.op === 'not' ? !truthy(v) : -num(v, '-');
    }
    case 'call': {
      const a = n.args.map((x) => evaluate(x, ctx));
      const [x, y] = a;
      switch (n.fn) {
        case 'len':
          return typeof x === 'string' || Array.isArray(x) ? x.length : 0;
        case 'lower':
          return typeof x === 'string' ? x.toLowerCase() : null;
        case 'upper':
          return typeof x === 'string' ? x.toUpperCase() : null;
        case 'contains':
          if (Array.isArray(x)) return x.some((e) => equals(e, y ?? null));
          return typeof x === 'string' && typeof y === 'string' ? x.includes(y) : false;
        case 'startsWith':
          return typeof x === 'string' && typeof y === 'string' ? x.startsWith(y) : false;
        case 'empty':
          return x === null || x === '' || (Array.isArray(x) && x.length === 0);
        case 'abs':
          return Math.abs(num(x ?? null, 'abs'));
        default:
          throw new ExpressionError(`Unknown function ${n.fn as string}`);
      }
    }
    case 'binary': {
      if (n.op === 'and') return truthy(evaluate(n.left, ctx)) && truthy(evaluate(n.right, ctx));
      if (n.op === 'or') return truthy(evaluate(n.left, ctx)) || truthy(evaluate(n.right, ctx));
      const l = evaluate(n.left, ctx);
      const r = evaluate(n.right, ctx);
      switch (n.op) {
        case '==':
          return equals(l, r);
        case '!=':
          return !equals(l, r);
        case '<':
        case '<=':
        case '>':
        case '>=':
          return compare(n.op, l, r);
        case 'in':
        case 'not in': {
          if (!Array.isArray(r)) throw new ExpressionError(`Operator ${n.op} needs a list on the right`);
          const found = r.some((e) => equals(e, l));
          return n.op === 'in' ? found : !found;
        }
        case '+':
          if (typeof l === 'string' && typeof r === 'string') return l + r;
          return num(l, '+') + num(r, '+');
        case '-':
          return num(l, '-') - num(r, '-');
        case '*':
          return num(l, '*') * num(r, '*');
        case '/': {
          const d = num(r, '/');
          if (d === 0) throw new ExpressionError('Division by zero');
          return num(l, '/') / d;
        }
        case '%': {
          const d = num(r, '%');
          if (d === 0) throw new ExpressionError('Division by zero');
          return num(l, '%') % d;
        }
        default:
          throw new ExpressionError(`Unknown operator ${n.op as string}`);
      }
    }
    default:
      throw new ExpressionError('Unknown node');
  }
}

const cache = new Map<string, CompiledExpression>();
/** compile() with a bounded cache; definitions reuse the same conditions constantly. */
export function compileCached(source: string): CompiledExpression {
  let c = cache.get(source);
  if (!c) {
    c = compile(source);
    if (cache.size > 5000) cache.clear();
    cache.set(source, c);
  }
  return c;
}
