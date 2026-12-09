// Small shared helpers. No network and no storage.
import { TOOL_NAMES } from './tools.js';

export const escapeHTML = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** The API returns HTML. This turns it into readable text for the model. */
export const htmlToText = (html) => {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  doc.querySelectorAll('br').forEach((node) => node.replaceWith('\n'));
  doc.querySelectorAll('p, li, h1, h2, h3, h4, div, tr').forEach((node) => node.append('\n'));
  return (doc.body?.textContent || '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

export const htmlImages = (html) => {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  return [...doc.querySelectorAll('img[src]')]
    .map((img) => img.getAttribute('src'))
    .filter((src) => /^https?:\/\//.test(src || ''))
    .filter((src) => !/emoji|vanillicon|gravatar/.test(src))
    .slice(0, 12);
};

/** A tiny, safe Markdown renderer. Text is escaped before any tag is added. */
export function renderMarkdown(source) {
  const blocks = [];
  let text = String(source ?? '');
  text = text.replace(/```[a-z]*\n?([\s\S]*?)```/gi, (_, code) => {
    const token = `\u0000B${blocks.length}\u0000`;
    blocks.push(`<pre><code>${escapeHTML(code.replace(/\n$/, ''))}</code></pre>`);
    return token;
  });

  let out = escapeHTML(text);
  out = out.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer noopener">$1</a>');
  out = out.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noreferrer noopener">$2</a>');

  const lines = out.split('\n');
  let html = '';
  let list = '';
  let paragraph = [];
  const flush = () => {
    if (paragraph.length) {
      html += `<p>${paragraph.join('<br>')}</p>`;
      paragraph = [];
    }
  };
  const closeList = () => {
    if (list) {
      html += `</${list}>`;
      list = '';
    }
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      closeList();
      continue;
    }
    if (/^\u0000B\d+\u0000$/.test(trimmed)) {
      flush();
      closeList();
      html += trimmed;
      continue;
    }
    const heading = trimmed.match(/^#{1,3} (.+)$/);
    if (heading) {
      flush();
      closeList();
      html += `<h3>${heading[1]}</h3>`;
      continue;
    }
    const bullet = trimmed.match(/^[-*] (.+)$/);
    if (bullet) {
      flush();
      if (list !== 'ul') {
        closeList();
        html += '<ul>';
        list = 'ul';
      }
      html += `<li>${bullet[1]}</li>`;
      continue;
    }
    const numbered = trimmed.match(/^\d+[.)] (.+)$/);
    if (numbered) {
      flush();
      if (list !== 'ol') {
        closeList();
        html += '<ol>';
        list = 'ol';
      }
      html += `<li>${numbered[1]}</li>`;
      continue;
    }
    paragraph.push(trimmed);
  }
  flush();
  closeList();

  blocks.forEach((block, index) => {
    html = html.replace(new RegExp(`\u0000B${index}\u0000`, 'g'), block);
  });
  return html;
}

// The list is generated from the toolkit, so a new tool can never be mistaken for prose.
export const isToolName = (name) => TOOL_NAMES.includes(name);

/** Finds a single {"tool": "...", "args": {...}} object in a model reply. */
export function extractToolCall(reply) {
  const text = String(reply ?? '');
  const candidates = [];

  const fence = /```(?:json)?\s*([\s\S]*?)```/g;
  let match;
  while ((match = fence.exec(text))) candidates.push(match[1].trim());
  candidates.push(text.trim());

  for (let start = 0; start < text.length; start++) {
    if (text[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index++) {
      const character = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') inString = true;
      else if (character === '{') depth++;
      else if (character === '}') {
        depth--;
        if (depth === 0) {
          candidates.push(text.slice(start, index + 1));
          break;
        }
      }
    }
  }

  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value.tool === 'string' && isToolName(value.tool) && Object.keys(value).length <= 2) {
        // The prompt asks for "args". ChatGPT often answers with "arguments", so both are read.
        const args = [value.args, value.arguments, value.parameters, value.input].find((item) => item && typeof item === 'object');
        return {
          tool: value.tool,
          args: args || {},
          source: candidate,
        };
      }
    } catch {
      // Not this one.
    }
  }
  return null;
}

export const uuid = () => crypto.randomUUID();
