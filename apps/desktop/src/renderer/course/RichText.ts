import { computed, defineComponent, h, type VNodeChild } from 'vue';
import { getMarkdown, parseMarkdownToStructure, type ParsedNode } from 'stream-markdown-parser';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { configureMarkdownIt } from '../markdown/lib/inlineMath';
import CodeBlock from './CodeBlock.vue';
import './rich-text.css';

const parser = configureMarkdownIt(
  getMarkdown('protein-code', {
    markdownItOptions: { html: false, linkify: true, breaks: true },
    enableMath: true,
    enableContainers: false,
    cjkFriendly: true,
  }),
);

function webLink(value: string) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password)
      return url.href;
  } catch {}
  return undefined;
}

type Builtin<T extends ParsedNode> = T extends ParsedNode
  ? string extends T['type']
    ? never
    : T
  : never;

function children(nodes: ParsedNode[]): VNodeChild[] {
  return nodes.map((node) => renderNode(node as Builtin<ParsedNode>));
}

function renderNode(node: Builtin<ParsedNode>): VNodeChild {
  switch (node.type) {
    case 'text':
      return node.content;
    case 'heading':
      return h('h' + node.level, children(node.children));
    case 'paragraph':
      return h('p', children(node.children));
    case 'strong':
      return h('strong', children(node.children));
    case 'emphasis':
      return h('em', children(node.children));
    case 'strikethrough':
      return h('del', children(node.children));
    case 'highlight':
      return h('mark', children(node.children));
    case 'insert':
      return h('ins', children(node.children));
    case 'superscript':
      return h('sup', children(node.children));
    case 'subscript':
      return h('sub', children(node.children));
    case 'thematic_break':
      return h('hr');
    case 'hardbreak':
      return h('br');
    case 'checkbox':
    case 'checkbox_input':
      return h('input', { type: 'checkbox', checked: node.checked, disabled: true });
    case 'list':
      return h(node.ordered ? 'ol' : 'ul', { start: node.start }, children(node.items));
    case 'list_item':
      return h('li', children(node.children));
    case 'admonition':
    case 'blockquote':
      return h('blockquote', children(node.children));
    case 'table':
      return h('div', { class: 'table-scroll', tabindex: 0 }, [
        h('table', [h('thead', [renderNode(node.header)]), h('tbody', children(node.rows))]),
      ]);
    case 'table_row':
      return h('tr', children(node.cells));
    case 'table_cell':
      return h(
        node.header ? 'th' : 'td',
        { style: { textAlign: node.align || 'left' } },
        children(node.children),
      );
    case 'inline_code':
      return h('code', node.code);
    case 'code_block':
      return h(CodeBlock, { language: node.language || '', code: node.code });
    case 'image':
    case 'link': {
      const image = node.type === 'image';
      const href = webLink(image ? node.src : node.href);
      const label = image ? [node.alt || '图片'] : children(node.children);
      return href
        ? h('a', { href, target: '_blank', rel: 'noopener noreferrer', title: href }, label)
        : h('span', label);
    }
    case 'math_inline':
    case 'math_block': {
      const displayMode = node.type === 'math_block';
      try {
        const formula = katex.renderToString(node.content, {
          displayMode,
          throwOnError: true,
          trust: false,
          maxSize: 12,
          maxExpand: 500,
          strict: 'ignore',
        });
        return h(displayMode ? 'div' : 'span', { class: 'math', innerHTML: formula });
      } catch {
        return h('code', node.content);
      }
    }
    case 'footnote_reference':
    case 'reference':
      return h('sup', '[' + node.id + ']');
    case 'footnote':
      return h('aside', { class: 'note' }, ['[' + node.id + '] ', ...children(node.children)]);
    case 'definition_list':
      return h('dl', children(node.items));
    case 'definition_item':
      return [h('dt', children(node.term)), h('dd', children(node.definition))];
    case 'html_inline':
    case 'html_block':
      return /^<br\s*\/?>$/i.test(node.raw) ? h('br') : node.raw;
    default:
      return node.raw ?? '';
  }
}

export default defineComponent({
  name: 'RichText',
  props: {
    text: { type: String, required: true },
    streaming: { type: Boolean, default: false },
  },
  setup(props) {
    const parsed = computed(() => {
      try {
        return {
          ok: true as const,
          nodes: parseMarkdownToStructure(props.text, parser, { final: !props.streaming }),
        };
      } catch {
        return { ok: false as const, nodes: [] as ParsedNode[] };
      }
    });
    return () => {
      const result = parsed.value;
      if (!result.ok) return h('div', { class: 'rich-text plain' }, props.text);
      return h('div', { class: ['rich-text', { 'is-streaming': props.streaming }] }, children(result.nodes));
    };
  },
});
