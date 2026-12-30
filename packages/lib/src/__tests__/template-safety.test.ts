// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import Handlebars from 'handlebars';
import { describe, it, expect } from 'vitest';
import {
  assertTemplateAllowed,
  compileAllowedTemplate,
  EMAIL_BODY_TEMPLATE,
  EMAIL_LAYOUT_TEMPLATE,
  EmailLayoutContentMissingError,
  TemplateNotAllowedError,
} from '../template-safety.js';

describe('email layout carries the text of the email', () => {
  it.each([
    '{{{content}}}',
    '<h1>{{companyName}}</h1>{{{ content }}}',
    '{{#if companyName}}<h1>{{companyName}}</h1>{{/if}}{{{content}}}',
    '{{#if companyName}}{{{content}}}{{/if}}{{{content}}}',
    '<!-- head -->{{{content}}}',
    '<!--[if !mso]><!--><p>x</p><!--<![endif]-->{{{content}}}',
    '<html><head><title>{{companyName}}</title><style>a > b {}</style></head><body>{{{content}}}</body></html>',
    '<a title="a > b" href="{{companyUrl}}">x</a><td>{{{content}}}</td>',
    '1 < 2 {{{content}}}',
    '{{#if companyLogo}}<img src="{{companyLogo}}">{{else}}<!-- none -->{{/if}}{{{content}}}',
  ])('takes %s', (source) => {
    expect(() => {
      assertTemplateAllowed(source, EMAIL_LAYOUT_TEMPLATE);
    }).not.toThrow();
  });

  it.each([
    '',
    '<p>No text</p>',
    '{{content}}',
    '{{!-- {{{content}}} --}}',
    '<!-- {{{content}}} -->',
    '{{{companyName}}}',
    '{{#if companyName}}{{{content}}}{{/if}}',
    '{{#if companyName}}x{{else}}{{{content}}}{{/if}}',
    '{{#unless companyName}}{{{content}}}{{/unless}}',
    '{{#if companyName}}<!--{{/if}}{{{content}}}',
    '{{#unless companyName}}<!--{{/unless}}{{{content}}}',
    '<!-- {{#if companyName}}-->{{/if}}{{{content}}}',
    '<style>{{{content}}}</style>',
    '<head><title>{{{content}}}</title></head>',
    '<TITLE >{{{content}}}</TITLE >',
    '<script>{{{content}}}',
    '<div title="{{{content}}}">x</div>',
    '{{#if companyName}}<style>{{/if}}{{{content}}}',
  ])('refuses %s, at the save and at the send', (source) => {
    expect(() => {
      assertTemplateAllowed(source, EMAIL_LAYOUT_TEMPLATE);
    }).toThrow(TemplateNotAllowedError);
    expect(() => compileAllowedTemplate(source, EMAIL_LAYOUT_TEMPLATE)).toThrow(
      EmailLayoutContentMissingError,
    );
  });

  it('asks no other template for it', () => {
    expect(() => {
      assertTemplateAllowed('Hello', EMAIL_BODY_TEMPLATE);
    }).not.toThrow();
  });
});

describe('assertTemplateAllowed', () => {
  it.each([
    'Hello {{firstName}}',
    '{{{content}}}',
    '{{! a comment }}Hi',
    '{{#if firstName}}Hi {{firstName}},{{else}}Hello,{{/if}}',
    '{{#unless reason}}No reason{{/unless}}',
    '{{#if a}}A{{else if b}}B{{else}}C{{/if}}',
    '{{#if a}}{{#if b}}nested{{/if}}{{/if}}',
    '{{this}} {{a.b}} {{items.[0]}}',
  ])('allows %s', (source) => {
    expect(() => {
      assertTemplateAllowed(source);
    }).not.toThrow();
  });

  it.each([
    ['{{#each items}}x{{/each}}', 'Only {{#if}} and {{#unless}} block helpers'],
    ['{{#with a}}x{{/with}}', 'Only {{#if}} and {{#unless}} block helpers'],
    ['{{> header}}', 'Partials are not allowed'],
    ['{{#> layout}}x{{/layout}}', 'Partials are not allowed'],
    ['{{lookup a b}}', 'Helpers are not allowed'],
    ['{{log a}}', 'Helpers are not allowed'],
    ['{{name key=value}}', 'Helpers are not allowed'],
    ['{{#if (eq a b)}}x{{/if}}', 'Only variables are allowed'],
    ['{{#if a b}}x{{/if}}', 'takes exactly one variable'],
    ['{{#if a key=1}}x{{/if}}', 'takes exactly one variable'],
    [
      '{{#if a}}x{{else}}{{#each b}}y{{/each}}{{/if}}',
      'Only {{#if}} and {{#unless}} block helpers',
    ],
    ['{{a.constructor}}', '"constructor" is not allowed'],
    ['{{__proto__}}', '"__proto__" is not allowed'],
    ['{{"literal"}}', 'Only variables are allowed'],
    ['{{../companyName}}', '"../companyName" is not allowed'],
    ['{{@root.companyName}}', '"@root.companyName" is not allowed'],
  ])('rejects %s', (source, message) => {
    expect(() => {
      assertTemplateAllowed(source);
    }).toThrow(TemplateNotAllowedError);
    expect(() => {
      assertTemplateAllowed(source);
    }).toThrow(message);
  });

  it('throws the parse error for invalid syntax', () => {
    expect(() => {
      assertTemplateAllowed('{{#if a}}unclosed');
    }).toThrow(/Parse error|doesn't match|Expecting/);
  });
});

describe('compileAllowedTemplate', () => {
  it('renders if/else blocks', () => {
    const render = compileAllowedTemplate('{{#if firstName}}Hi {{firstName}}{{else}}Hello{{/if}}');
    expect(render({ firstName: 'Ann' })).toBe('Hi Ann');
    expect(render({})).toBe('Hello');
  });

  it('escapes {{var}} and leaves {{{var}}} raw', () => {
    const render = compileAllowedTemplate('{{v}}|{{{v}}}');
    expect(render({ v: '<b>&"</b>' })).toBe('&lt;b&gt;&amp;&quot;&lt;/b&gt;|<b>&"</b>');
  });

  it('leaves {{var}} raw with noEscape, as Handlebars noEscape does', () => {
    const source = '{{v}}|{{{v}}}|{{#if v}}{{v}}{{/if}}';
    const variables = { v: '<b>&"</b>' };
    expect(compileAllowedTemplate(source, { noEscape: true })(variables)).toBe(
      Handlebars.compile(source, { noEscape: true })(variables),
    );
  });

  it('never reads inherited properties', () => {
    const render = compileAllowedTemplate('[{{toString}}][{{a.hasOwnProperty}}]');
    expect(render({ a: {} })).toBe('[][]');
  });

  it('rejects before rendering', () => {
    expect(() => compileAllowedTemplate('{{#each a}}x{{/each}}')).toThrow(TemplateNotAllowedError);
  });

  // The renderer replaces Handlebars.compile for operator templates, so its
  // output must match Handlebars for every construct it allows.
  it.each([
    ['{{#if a}}A{{else if b}}B{{else}}C{{/if}}', { b: 1 }],
    ['{{#unless a}}none{{else}}some{{/unless}}', { a: [] }],
    ['{{#if n}}yes{{else}}no{{/if}} {{n}} {{f}} {{t}}', { n: 0, f: false, t: true }],
    [
      '{{list}} {{obj}} {{missing}} {{nested.x.y}}',
      { list: [1, 'a'], obj: {}, nested: { x: { y: 3 } } },
    ],
    ['  {{#if a}}\n  line\n  {{/if}}\n{{~v~}}  end', { a: true, v: 'V' }],
    ['{{! comment }}{{{html}}}{{html}}', { html: "<i>'x'</i>" }],
  ])('matches Handlebars for %s', (source, variables) => {
    expect(compileAllowedTemplate(source)(variables)).toBe(Handlebars.compile(source)(variables));
  });
});

describe('HTML email bodies', () => {
  it.each(['{{{firstName}}}', 'Hi {{& firstName}}', '{{#if a}}{{{message}}}{{/if}}'])(
    'refuses the raw variable in %s',
    (source) => {
      expect(() => {
        assertTemplateAllowed(source, EMAIL_BODY_TEMPLATE);
      }).toThrow(TemplateNotAllowedError);
    },
  );

  it('accepts raw variables in subjects and SMS, and {{{content}}} in the layout', () => {
    expect(() => {
      assertTemplateAllowed('{{{companyName}}} receipt');
      assertTemplateAllowed('{{{firstName}}}, your session ended', { noEscape: true });
      assertTemplateAllowed('<div>{{{content}}}</div>', EMAIL_LAYOUT_TEMPLATE);
    }).not.toThrow();
    expect(() => {
      assertTemplateAllowed('{{{content}}}{{{companyName}}}', EMAIL_LAYOUT_TEMPLATE);
    }).toThrow(TemplateNotAllowedError);
  });

  it('renders a stored raw variable escaped, and keeps the layout content raw', () => {
    const vars = { firstName: '<a href="https://evil.example">x</a>', content: '<p>Body</p>' };
    expect(compileAllowedTemplate('Hi {{{firstName}}}', EMAIL_BODY_TEMPLATE)(vars)).toBe(
      'Hi &lt;a href&#x3D;&quot;https://evil.example&quot;&gt;x&lt;/a&gt;',
    );
    expect(
      compileAllowedTemplate('{{{content}}}{{{firstName}}}', EMAIL_LAYOUT_TEMPLATE)(vars),
    ).toBe('<p>Body</p>&lt;a href&#x3D;&quot;https://evil.example&quot;&gt;x&lt;/a&gt;');
    // Plain text keeps rendering raw.
    expect(compileAllowedTemplate('{{{firstName}}}', { noEscape: true })(vars)).toBe(
      vars.firstName,
    );
  });
});
