import { describe, expect, it } from 'vitest';
import { fixLatexEscapes, parseJsonLoose } from '../llm.ts';

describe('parseJsonLoose', () => {
  it('parses clean JSON', () => {
    expect(parseJsonLoose('{"a": 1}')).toEqual({ a: 1 });
  });
  it('strips markdown fences', () => {
    expect(parseJsonLoose('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(parseJsonLoose('```\n{"a": 1}\n```')).toEqual({ a: 1 });
  });
  it('extracts the object from surrounding prose', () => {
    expect(parseJsonLoose('Sure! Here is the data: {"a": 1} Hope that helps.')).toEqual({ a: 1 });
  });
  it('throws a readable error on garbage', () => {
    expect(() => parseJsonLoose('no json here')).toThrow('Could not parse AI JSON response');
  });
});

describe('fixLatexEscapes', () => {
  it('leaves valid JSON escapes alone', () => {
    expect(fixLatexEscapes('{"a": "line\\nbreak \\"quoted\\" \\\\ \\u00e9"}')).toBe('{"a": "line\\nbreak \\"quoted\\" \\\\ \\u00e9"}');
  });
  it('doubles invalid escapes from bare LaTeX (\\alpha, \\ce)', () => {
    expect(JSON.parse(fixLatexEscapes('{"f": "$\\alpha + \\ce{H2O}$"}'))).toEqual({ f: '$\\alpha + \\ce{H2O}$' });
  });
  it('rescues LaTeX commands that collide with JSON escapes (\\theta, \\frac, \\times)', () => {
    expect(JSON.parse(fixLatexEscapes('{"f": "$\\theta = \\frac{a}{b} \\times 2$"}'))).toEqual({ f: '$\\theta = \\frac{a}{b} \\times 2$' });
  });
  it('keeps real newline escapes that just precede text', () => {
    expect(JSON.parse(fixLatexEscapes('{"f": "first\\nThe second line"}'))).toEqual({ f: 'first\nThe second line' });
  });
});
