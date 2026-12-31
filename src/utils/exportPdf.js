import { jsPDF } from 'jspdf'
import interRegularUrl from '@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf?url'
import interItalicUrl from '@expo-google-fonts/inter/400Regular_Italic/Inter_400Regular_Italic.ttf?url'
import interBoldUrl from '@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf?url'
import interBoldItalicUrl from '@expo-google-fonts/inter/700Bold_Italic/Inter_700Bold_Italic.ttf?url'
import monoRegularUrl from '@expo-google-fonts/roboto-mono/400Regular/RobotoMono_400Regular.ttf?url'
import monoBoldUrl from '@expo-google-fonts/roboto-mono/700Bold/RobotoMono_700Bold.ttf?url'
import { getNoteExportMetadata, getSafeExportFilename } from './export'

const PAGE_WIDTH = 595.28 // A4 width in pt
const PAGE_HEIGHT = 841.89 // A4 height in pt
const MARGIN_X = 48
const MARGIN_TOP = 48
const MARGIN_BOTTOM = 52
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2
const DEFAULT_HIGHLIGHT_COLOR = '#fef08a'
const ACCENT_RGB = [124, 58, 237] // #7c3aed
const TEXT_MAIN_RGB = [29, 29, 31] // #1d1d1f
const TEXT_MUTED_RGB = [107, 114, 128] // #6b7280
const BORDER_RGB = [229, 229, 234] // #e5e5ea

const FONT_DEFINITIONS = [
  { key: 'interRegular', url: interRegularUrl, vfsName: 'Inter-Regular.ttf', family: 'Inter', style: 'normal' },
  { key: 'interItalic', url: interItalicUrl, vfsName: 'Inter-Italic.ttf', family: 'Inter', style: 'italic' },
  { key: 'interBold', url: interBoldUrl, vfsName: 'Inter-Bold.ttf', family: 'Inter', style: 'bold' },
  { key: 'interBoldItalic', url: interBoldItalicUrl, vfsName: 'Inter-BoldItalic.ttf', family: 'Inter', style: 'bolditalic' },
  { key: 'monoRegular', url: monoRegularUrl, vfsName: 'RobotoMono-Regular.ttf', family: 'RobotoMono', style: 'normal' },
  { key: 'monoBold', url: monoBoldUrl, vfsName: 'RobotoMono-Bold.ttf', family: 'RobotoMono', style: 'bold' },
]

let cachedFontsPromise = null
const emojiImageCache = new Map()
const emojiSegmenter = typeof Intl !== 'undefined' && Intl.Segmenter
  ? new Intl.Segmenter('en', { granularity: 'grapheme' })
  : null

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  const parts = []
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)))
  }
  return btoa(parts.join(''))
}

async function fetchFontBase64(url) {
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`Failed to fetch font asset: ${response.status}`)
  }
  const buffer = await response.arrayBuffer()
  return arrayBufferToBase64(buffer)
}

async function loadAllFontsBase64() {
  if (!cachedFontsPromise) {
    cachedFontsPromise = Promise.all(
      FONT_DEFINITIONS.map(async (def) => ({
        ...def,
        base64: await fetchFontBase64(def.url),
      }))
    ).catch((err) => {
      cachedFontsPromise = null
      throw err
    })
  }
  return cachedFontsPromise
}

async function registerFonts(doc, customFonts) {
  try {
    const fonts = customFonts
      ? FONT_DEFINITIONS.map((def) => ({ ...def, base64: customFonts[def.key] })).filter((f) => Boolean(f.base64))
      : await loadAllFontsBase64()

    if (fonts.length === 0) return false
    for (const font of fonts) {
      doc.addFileToVFS(font.vfsName, font.base64)
      doc.addFont(font.vfsName, font.family, font.style)
    }
    return true
  } catch (err) {
    console.warn('Could not load custom Unicode PDF fonts, falling back to built-in fonts:', err)
    return false
  }
}

/**
 * Parses a hex (#RGB / #RRGGBB) or rgb()/rgba() CSS color into an [r, g, b] tuple.
 */
const NAMED_COLORS = {
  blue: [59, 130, 246],
  green: [16, 185, 129],
  purple: [124, 58, 237],
  yellow: [234, 179, 8],
  orange: [249, 115, 22],
  salmon: [239, 68, 68],
  red: [239, 68, 68],
  pink: [236, 72, 153],
  grey: [100, 116, 139],
  gray: [100, 116, 139],
}

export function parseColorToRgb(colorStr, fallback = [254, 240, 138]) {
  if (!colorStr || typeof colorStr !== 'string') return fallback
  const trimmed = colorStr.trim().toLowerCase()
  if (NAMED_COLORS[trimmed]) return NAMED_COLORS[trimmed]

  const hexMatch = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (hexMatch) {
    let hex = hexMatch[1]
    if (hex.length === 3) {
      hex = hex.split('').map((ch) => ch + ch).join('')
    }
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ]
  }

  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i)
  if (rgbMatch) {
    return [
      Math.min(255, parseInt(rgbMatch[1], 10)),
      Math.min(255, parseInt(rgbMatch[2], 10)),
      Math.min(255, parseInt(rgbMatch[3], 10)),
    ]
  }

  return fallback
}

function blendWithWhite(rgb, weight = 0.14) {
  return rgb.map((ch) => Math.round(255 * (1 - weight) + ch * weight))
}

function splitGraphemes(text) {
  if (!text) return []
  if (emojiSegmenter) {
    return Array.from(emojiSegmenter.segment(text), (seg) => seg.segment)
  }
  return Array.from(text)
}

function isEmojiGrapheme(grapheme) {
  return /\p{Extended_Pictographic}/u.test(grapheme)
}

function getEmojiDataUrl(emoji) {
  if (typeof document === 'undefined') return null
  if (emojiImageCache.has(emoji)) return emojiImageCache.get(emoji)

  const canvas = document.createElement('canvas')
  const size = 48
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.font = '36px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'
  ctx.fillText(emoji, size / 2, size / 2 + 2)

  const dataUrl = canvas.toDataURL('image/png')
  emojiImageCache.set(emoji, dataUrl)
  return dataUrl
}

function sanitizeFallbackLatin1(text) {
  const normalized = text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2014/g, '--')
    .replace(/\u2013/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/\u2192/g, '->')
    .replace(/\u2190/g, '<-')
    .replace(/\u2022/g, '*')
  return Array.from(normalized)
    .filter((ch) => ch.charCodeAt(0) <= 255)
    .join('')
}

function splitSegmentEmojis(text, marks, hasUnicodeFont) {
  if (!text) return []
  const graphemes = splitGraphemes(text)
  const parts = []
  let buffer = ''

  const flushBuffer = () => {
    if (!buffer) return
    const safe = hasUnicodeFont ? buffer : sanitizeFallbackLatin1(buffer)
    if (safe) {
      parts.push({ kind: 'text', text: safe, ...marks })
    }
    buffer = ''
  }

  for (const g of graphemes) {
    if (isEmojiGrapheme(g)) {
      flushBuffer()
      parts.push({ kind: 'emoji', text: g, ...marks })
    } else {
      buffer += g
    }
  }
  flushBuffer()
  return parts
}

function extractMarks(marks = [], inherited = {}) {
  const result = {
    bold: Boolean(inherited.bold),
    italic: Boolean(inherited.italic),
    strike: Boolean(inherited.strike),
    code: Boolean(inherited.code),
    highlight: inherited.highlight || null,
    link: inherited.link || null,
  }

  for (const mark of marks) {
    if (!mark || !mark.type) continue
    switch (mark.type) {
      case 'bold':
        result.bold = true
        break
      case 'italic':
        result.italic = true
        break
      case 'strike':
        result.strike = true
        break
      case 'code':
        result.code = true
        break
      case 'highlight':
        result.highlight = mark.attrs?.color || DEFAULT_HIGHLIGHT_COLOR
        break
      case 'link':
        result.link = mark.attrs?.href || null
        break
      default:
        break
    }
  }

  return result
}

function collectInlineTokens(nodes = [], hasUnicodeFont, inheritedMarks = {}) {
  const tokens = []

  for (const node of nodes) {
    if (!node) continue

    if (node.type === 'hardBreak') {
      tokens.push({ kind: 'break' })
      continue
    }

    if (node.type === 'text') {
      const text = (node.text || '').replace(/\r\n?/g, '\n')
      const marks = extractMarks(node.marks, inheritedMarks)
      const segments = text.split('\n')

      segments.forEach((segment, idx) => {
        if (idx > 0) {
          tokens.push({ kind: 'break' })
        }
        if (!segment) return

        const pieces = splitSegmentEmojis(segment, marks, hasUnicodeFont)
        for (const piece of pieces) {
          if (piece.kind === 'emoji') {
            tokens.push({ ...piece, isSpace: false })
            continue
          }
          const wordMatches = piece.text.match(/(\s+|\S+)/g) || []
          for (const chunk of wordMatches) {
            tokens.push({
              ...piece,
              text: chunk,
              isSpace: /^\s+$/.test(chunk),
            })
          }
        }
      })
      continue
    }

    if (Array.isArray(node.content)) {
      const mergedMarks = extractMarks(node.marks, inheritedMarks)
      tokens.push(...collectInlineTokens(node.content, hasUnicodeFont, mergedMarks))
    }
  }

  return tokens
}

function normalizeContentToDoc(content) {
  if (!content) return { type: 'doc', content: [] }

  if (typeof content === 'string') {
    const trimmed = content.trim()
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed)
        if (parsed && parsed.type === 'doc') return parsed
      } catch {
        // Treat as plain text if not valid JSON
      }
    }
    const paragraphs = content.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    }))
    return { type: 'doc', content: paragraphs }
  }

  if (typeof content === 'object' && Array.isArray(content.content)) {
    return content
  }

  return { type: 'doc', content: [] }
}

class PdfRenderer {
  constructor(doc, hasUnicodeFont, noteMeta) {
    this.doc = doc
    this.hasUnicodeFont = hasUnicodeFont
    this.noteMeta = noteMeta
    this.y = MARGIN_TOP
    this.maxY = PAGE_HEIGHT - MARGIN_BOTTOM
  }

  getFontFamily(isMono) {
    if (this.hasUnicodeFont) {
      return isMono ? 'RobotoMono' : 'Inter'
    }
    return isMono ? 'courier' : 'helvetica'
  }

  getFontStyle(bold, italic, isMono) {
    if (isMono && this.hasUnicodeFont) {
      return bold ? 'bold' : 'normal'
    }
    if (bold && italic) return 'bolditalic'
    if (bold) return 'bold'
    if (italic) return 'italic'
    return 'normal'
  }

  applyTokenFont(token, style) {
    const isMono = Boolean(token.code || style.isCodeBlock)
    const bold = Boolean(token.bold || style.bold)
    const italic = Boolean(token.italic || style.italic) && !isMono
    const fontSize = token.code && !style.isCodeBlock ? style.fontSize * 0.88 : style.fontSize

    this.doc.setFont(this.getFontFamily(isMono), this.getFontStyle(bold, italic, isMono))
    this.doc.setFontSize(fontSize)
    return fontSize
  }

  measureTokenWidth(token, style) {
    if (token.kind === 'emoji') {
      return style.fontSize * 1.05
    }
    this.applyTokenFont(token, style)
    return this.doc.getTextWidth(token.text)
  }

  splitWordToFit(token, maxWidth, style) {
    if (token.kind === 'emoji') return [token]
    this.applyTokenFont(token, style)

    const chars = splitGraphemes(token.text)
    const chunks = []
    let current = ''

    for (const ch of chars) {
      const candidate = current + ch
      if (current && this.doc.getTextWidth(candidate) > maxWidth) {
        chunks.push({ ...token, text: current })
        current = ch
      } else {
        current = candidate
      }
    }
    if (current) {
      chunks.push({ ...token, text: current })
    }
    return chunks
  }

  layoutTokens(tokens, maxWidth, style) {
    const lines = []
    let currentTokens = []
    let currentWidth = 0

    const pushCurrentLine = () => {
      lines.push({
        tokens: currentTokens,
        lineHeight: style.lineHeight,
        fontSize: style.fontSize,
        color: style.color || TEXT_MAIN_RGB,
        strike: Boolean(style.strike),
      })
      currentTokens = []
      currentWidth = 0
    }

    for (const token of tokens) {
      if (token.kind === 'break') {
        pushCurrentLine()
        continue
      }

      const tokenWidth = this.measureTokenWidth(token, style)

      if (currentTokens.length === 0 && token.isSpace) {
        // Preserve leading spaces only right after explicit break? Usually skip wrap-leading space;
        // keep explicit spacing inside prose minimal by skipping leading space on wrapped lines.
        if (lines.length > 0 && lines[lines.length - 1].endedByWrap) {
          continue
        }
      }

      if (currentWidth + tokenWidth > maxWidth && currentTokens.length > 0) {
        if (token.isSpace) {
          // Consume trailing space at wrap boundary so next line stays flush left
          lines.push({
            tokens: currentTokens,
            lineHeight: style.lineHeight,
            fontSize: style.fontSize,
            color: style.color || TEXT_MAIN_RGB,
            strike: Boolean(style.strike),
            endedByWrap: true,
          })
          currentTokens = []
          currentWidth = 0
          continue
        }

        lines.push({
          tokens: currentTokens,
          lineHeight: style.lineHeight,
          fontSize: style.fontSize,
          color: style.color || TEXT_MAIN_RGB,
          strike: Boolean(style.strike),
          endedByWrap: true,
        })
        currentTokens = []
        currentWidth = 0
      }

      if (tokenWidth > maxWidth && !token.isSpace) {
        const subTokens = this.splitWordToFit(token, maxWidth, style)
        for (let i = 0; i < subTokens.length; i++) {
          const sub = subTokens[i]
          const subWidth = this.measureTokenWidth(sub, style)
          if (currentWidth + subWidth > maxWidth && currentTokens.length > 0) {
            lines.push({
              tokens: currentTokens,
              lineHeight: style.lineHeight,
              fontSize: style.fontSize,
              color: style.color || TEXT_MAIN_RGB,
              strike: Boolean(style.strike),
              endedByWrap: true,
            })
            currentTokens = []
            currentWidth = 0
          }
          currentTokens.push({ ...sub, xOffset: currentWidth, width: subWidth })
          currentWidth += subWidth
        }
        continue
      }

      currentTokens.push({ ...token, xOffset: currentWidth, width: tokenWidth })
      currentWidth += tokenWidth
    }

    if (currentTokens.length > 0 || lines.length === 0) {
      pushCurrentLine()
    }

    return lines
  }

  ensureSpace(neededHeight) {
    if (this.y + neededHeight > this.maxY) {
      this.doc.addPage()
      this.y = MARGIN_TOP
      return true
    }
    return false
  }

  drawMergedMarkPills(line, startX, baselineY, getRunKey, getRgb, { padX, topRatio, heightRatio, radius }) {
    const tokens = line.tokens
    let i = 0

    while (i < tokens.length) {
      const key = getRunKey(tokens[i])
      if (!key) {
        i++
        continue
      }

      let j = i
      while (j + 1 < tokens.length && getRunKey(tokens[j + 1]) === key) {
        j++
      }

      // Trim leading/trailing pure whitespace only when outer ends are unstyled spaces
      let startIdx = i
      while (startIdx < j && tokens[startIdx].isSpace) {
        startIdx++
      }
      let endIdx = j
      while (endIdx > startIdx && tokens[endIdx].isSpace) {
        endIdx--
      }

      const firstTok = tokens[startIdx]
      const lastTok = tokens[endIdx]
      if (!firstTok.isSpace || !lastTok.isSpace) {
        const runStartX = startX + firstTok.xOffset
        const runWidth = lastTok.xOffset + lastTok.width - firstTok.xOffset
        if (runWidth > 0) {
          const boxY = baselineY - line.fontSize * topRatio
          const boxH = line.fontSize * heightRatio
          const [r, g, b] = getRgb(key)
          this.doc.setFillColor(r, g, b)
          this.doc.roundedRect(runStartX - padX, boxY, runWidth + padX * 2, boxH, radius, radius, 'F')
        }
      }

      i = j + 1
    }
  }

  drawLine(line, startX, style) {
    const baselineY = this.y + line.fontSize * 0.92

    this.drawMergedMarkPills(
      line,
      startX,
      baselineY,
      (tok) => tok.highlight || null,
      (color) => parseColorToRgb(color),
      { padX: 1.8, topRatio: 0.87, heightRatio: 1.18, radius: 2.2 }
    )

    if (!style?.isCodeBlock) {
      this.drawMergedMarkPills(
        line,
        startX,
        baselineY,
        (tok) => (tok.code && !tok.highlight ? 'code' : null),
        () => [240, 240, 244],
        { padX: 1.8, topRatio: 0.82, heightRatio: 1.12, radius: 2 }
      )
    }

    for (const token of line.tokens) {
      const tokenX = startX + token.xOffset

      if (token.kind === 'emoji') {
        const dataUrl = getEmojiDataUrl(token.text)
        if (dataUrl) {
          const imgSize = line.fontSize * 0.95
          this.doc.addImage(dataUrl, 'PNG', tokenX, baselineY - imgSize * 0.82, imgSize, imgSize)
        }
      } else {
        const effectiveFontSize = this.applyTokenFont(token, style)
        const textRgb = token.link
          ? [37, 99, 235]
          : (line.color || TEXT_MAIN_RGB)
        this.doc.setTextColor(textRgb[0], textRgb[1], textRgb[2])

        if (token.link && typeof this.doc.textWithLink === 'function') {
          this.doc.textWithLink(token.text, tokenX, baselineY, { url: token.link })
        } else {
          this.doc.text(token.text, tokenX, baselineY)
        }

        if (token.link) {
          this.doc.setDrawColor(37, 99, 235)
          this.doc.setLineWidth(0.6)
          this.doc.line(tokenX, baselineY + 1.5, tokenX + token.width, baselineY + 1.5)
        }

        if (token.strike || line.strike) {
          this.doc.setDrawColor(textRgb[0], textRgb[1], textRgb[2])
          this.doc.setLineWidth(Math.max(0.65, effectiveFontSize * 0.065))
          const strikeY = baselineY - effectiveFontSize * 0.31
          this.doc.line(tokenX, strikeY, tokenX + token.width, strikeY)
        }
      }
    }

    this.y += line.lineHeight
  }

  renderHeader() {
    const { title, dateStr, categoryName, categoryColor } = this.noteMeta

    // Category pill + date row
    let metaRowHeight = 0
    let cursorX = MARGIN_X

    if (categoryName) {
      const catRgb = parseColorToRgb(categoryColor, ACCENT_RGB)
      const bgRgb = blendWithWhite(catRgb, 0.14)
      const labelText = this.hasUnicodeFont ? categoryName : sanitizeFallbackLatin1(categoryName)

      this.doc.setFont(this.getFontFamily(false), 'bold')
      this.doc.setFontSize(8.5)
      const textWidth = this.doc.getTextWidth(labelText)
      const pillW = textWidth + 20
      const pillH = 17

      this.doc.setFillColor(bgRgb[0], bgRgb[1], bgRgb[2])
      this.doc.roundedRect(cursorX, this.y, pillW, pillH, 8.5, 8.5, 'F')

      this.doc.setFillColor(catRgb[0], catRgb[1], catRgb[2])
      this.doc.circle(cursorX + 9, this.y + pillH / 2, 2.7, 'F')

      this.doc.setTextColor(catRgb[0], catRgb[1], catRgb[2])
      this.doc.text(labelText, cursorX + 15, this.y + 11.4)

      cursorX += pillW + 10
      metaRowHeight = pillH
    }

    this.doc.setFont(this.getFontFamily(false), 'normal')
    this.doc.setFontSize(8.5)
    this.doc.setTextColor(TEXT_MUTED_RGB[0], TEXT_MUTED_RGB[1], TEXT_MUTED_RGB[2])
    const safeDate = this.hasUnicodeFont ? dateStr : sanitizeFallbackLatin1(dateStr)
    const dateY = categoryName ? this.y + 11.4 : this.y + 9
    this.doc.text(safeDate, cursorX, dateY)
    metaRowHeight = Math.max(metaRowHeight, 13)

    this.y += metaRowHeight + 10

    // Note title
    const titleTokens = collectInlineTokens(
      [{ type: 'text', text: title || 'Untitled Note' }],
      this.hasUnicodeFont
    )
    const titleStyle = {
      fontSize: 21,
      lineHeight: 27,
      bold: true,
      color: [17, 24, 39],
    }
    const titleLines = this.layoutTokens(titleTokens, CONTENT_WIDTH, titleStyle)
    for (const line of titleLines) {
      this.ensureSpace(line.lineHeight)
      this.drawLine(line, MARGIN_X, titleStyle)
    }

    this.y += 8
    this.doc.setDrawColor(BORDER_RGB[0], BORDER_RGB[1], BORDER_RGB[2])
    this.doc.setLineWidth(0.8)
    this.doc.line(MARGIN_X, this.y, PAGE_WIDTH - MARGIN_X, this.y)
    this.y += 16
  }

  renderHeading(node, x, width) {
    const level = Math.min(3, Math.max(1, node.attrs?.level || 1))
    const specs = {
      1: { fontSize: 18, lineHeight: 23.5, spaceBefore: 12, spaceAfter: 5 },
      2: { fontSize: 14.5, lineHeight: 19.5, spaceBefore: 10, spaceAfter: 4 },
      3: { fontSize: 12, lineHeight: 16.5, spaceBefore: 8, spaceAfter: 3 },
    }[level]

    const style = {
      fontSize: specs.fontSize,
      lineHeight: specs.lineHeight,
      bold: true,
      color: TEXT_MAIN_RGB,
    }
    const tokens = collectInlineTokens(node.content || [], this.hasUnicodeFont)
    const lines = this.layoutTokens(tokens, width, style)

    if (this.y > MARGIN_TOP + 20) {
      this.y += specs.spaceBefore
    }

    const totalHeadingHeight = lines.reduce((acc, l) => acc + l.lineHeight, 0)
    // Keep heading attached to at least ~22pt of following block content
    this.ensureSpace(totalHeadingHeight + 22)

    for (const line of lines) {
      this.ensureSpace(line.lineHeight)
      this.drawLine(line, x, style)
    }
    this.y += specs.spaceAfter
  }

  renderParagraph(node, x, width, styleOverrides = {}) {
    const hasContent = Array.isArray(node.content) && node.content.length > 0
    if (!hasContent) {
      this.ensureSpace(11)
      this.y += 11
      return
    }

    const style = {
      fontSize: styleOverrides.fontSize || 10.5,
      lineHeight: styleOverrides.lineHeight || 16.6,
      color: styleOverrides.color || TEXT_MAIN_RGB,
      bold: Boolean(styleOverrides.bold),
      italic: Boolean(styleOverrides.italic),
      strike: Boolean(styleOverrides.strike),
    }

    const tokens = collectInlineTokens(node.content, this.hasUnicodeFont)
    const lines = this.layoutTokens(tokens, width, style)

    for (const line of lines) {
      this.ensureSpace(line.lineHeight)
      this.drawLine(line, x, style)
    }

    if (styleOverrides.spaceAfter !== undefined) {
      this.y += styleOverrides.spaceAfter
    } else {
      this.y += 5.5
    }
  }

  drawCheckbox(x, topY, checked) {
    const boxSize = 9.5
    const boxY = topY + 2.6

    if (checked) {
      this.doc.setFillColor(ACCENT_RGB[0], ACCENT_RGB[1], ACCENT_RGB[2])
      this.doc.setDrawColor(ACCENT_RGB[0], ACCENT_RGB[1], ACCENT_RGB[2])
      this.doc.roundedRect(x, boxY, boxSize, boxSize, 2, 2, 'FD')

      this.doc.setDrawColor(255, 255, 255)
      this.doc.setLineWidth(1.25)
      this.doc.line(x + 2.2, boxY + 4.9, x + 4.1, boxY + 6.9)
      this.doc.line(x + 4.1, boxY + 6.9, x + 7.4, boxY + 2.8)
    } else {
      this.doc.setFillColor(255, 255, 255)
      this.doc.setDrawColor(156, 163, 175)
      this.doc.setLineWidth(0.9)
      this.doc.roundedRect(x, boxY, boxSize, boxSize, 2, 2, 'FD')
    }
  }

  drawBulletMarker(x, topY, depth) {
    const cy = topY + 7.3
    const cx = x + 4.5
    if (depth % 3 === 0) {
      this.doc.setFillColor(TEXT_MAIN_RGB[0], TEXT_MAIN_RGB[1], TEXT_MAIN_RGB[2])
      this.doc.circle(cx, cy, 1.8, 'F')
    } else if (depth % 3 === 1) {
      this.doc.setDrawColor(TEXT_MAIN_RGB[0], TEXT_MAIN_RGB[1], TEXT_MAIN_RGB[2])
      this.doc.setLineWidth(0.8)
      this.doc.circle(cx, cy, 1.8, 'S')
    } else {
      this.doc.setFillColor(TEXT_MAIN_RGB[0], TEXT_MAIN_RGB[1], TEXT_MAIN_RGB[2])
      this.doc.rect(cx - 1.5, cy - 1.5, 3, 3, 'F')
    }
  }

  renderList(listNode, listType, x, width, depth = 0, parentOverrides = {}) {
    const items = listNode.content || []
    let index = listNode.attrs?.start || 1
    let gutterWidth = 16
    if (listType === 'ordered') {
      const maxLabel = `${index + Math.max(0, items.length - 1)}.`
      this.doc.setFont(this.getFontFamily(false), 'normal')
      this.doc.setFontSize(10.5)
      gutterWidth = Math.max(20, this.doc.getTextWidth(maxLabel) + 8)
    }

    for (const item of items) {
      if (!item) continue
      const isTask = listType === 'task' || item.type === 'taskItem'
      const isChecked = isTask && Boolean(item.attrs?.checked)

      const itemOverrides = {
        ...parentOverrides,
        strike: Boolean(parentOverrides.strike || isChecked),
        color: isChecked ? TEXT_MUTED_RGB : (parentOverrides.color || TEXT_MAIN_RGB),
        spaceAfter: 3,
      }

      let markerDrawn = false
      const drawMarkerAtCurrentLine = () => {
        if (markerDrawn) return
        markerDrawn = true
        this.ensureSpace(16.6)
        if (isTask) {
          this.drawCheckbox(x + 1, this.y, isChecked)
        } else if (listType === 'ordered') {
          this.doc.setFont(this.getFontFamily(false), 'normal')
          this.doc.setFontSize(10.5)
          const labelColor = itemOverrides.color || TEXT_MAIN_RGB
          this.doc.setTextColor(labelColor[0], labelColor[1], labelColor[2])
          this.doc.text(`${index}.`, x + 1, this.y + 10.5 * 0.92)
        } else {
          this.drawBulletMarker(x + 1, this.y, depth)
        }
      }

      const itemChildren = item.content || []
      if (itemChildren.length === 0) {
        drawMarkerAtCurrentLine()
        this.y += 16.6
      } else {
        for (const child of itemChildren) {
          if (!markerDrawn && child.type !== 'bulletList' && child.type !== 'orderedList' && child.type !== 'taskList') {
            drawMarkerAtCurrentLine()
          }
          this.renderBlock(child, x + gutterWidth, width - gutterWidth, depth + 1, itemOverrides)
        }
      }

      if (listType === 'ordered') index++
    }

    if (depth === 0) {
      this.y += 4
    }
  }

  renderBlockquote(node, x, width) {
    const padX = 12
    const padY = 8
    const innerWidth = width - padX - 8
    const linesToDraw = []

    const style = {
      fontSize: 10.5,
      lineHeight: 16.2,
      italic: true,
      color: [75, 85, 99],
    }

    const children = node.content || []
    children.forEach((child, idx) => {
      if (child.type === 'paragraph' || child.type === 'heading') {
        const tokens = collectInlineTokens(child.content || [], this.hasUnicodeFont)
        const wrapped = this.layoutTokens(tokens, innerWidth, style)
        linesToDraw.push(...wrapped)
        if (idx < children.length - 1) {
          linesToDraw.push({ spacer: 5 })
        }
      } else if (Array.isArray(child.content)) {
        const tokens = collectInlineTokens(child.content, this.hasUnicodeFont)
        const wrapped = this.layoutTokens(tokens, innerWidth, style)
        linesToDraw.push(...wrapped)
      }
    })

    if (linesToDraw.length === 0) return

    this.y += 3
    let cursor = 0
    while (cursor < linesToDraw.length) {
      this.ensureSpace(padY * 2 + 17)
      const sliceStart = cursor
      let sliceHeight = padY * 2

      while (cursor < linesToDraw.length) {
        const entryHeight = linesToDraw[cursor].spacer || linesToDraw[cursor].lineHeight
        if (cursor > sliceStart && this.y + sliceHeight + entryHeight > this.maxY) {
          break
        }
        sliceHeight += entryHeight
        cursor++
      }

      // Draw background & left accent border behind slice
      this.doc.setFillColor(246, 243, 255)
      this.doc.roundedRect(x, this.y, width, sliceHeight, 3, 3, 'F')
      this.doc.setFillColor(ACCENT_RGB[0], ACCENT_RGB[1], ACCENT_RGB[2])
      this.doc.rect(x, this.y, 3, sliceHeight, 'F')

      this.y += padY
      for (let i = sliceStart; i < cursor; i++) {
        const entry = linesToDraw[i]
        if (entry.spacer) {
          this.y += entry.spacer
        } else {
          this.drawLine(entry, x + padX, style)
        }
      }
      this.y += padY

      if (cursor < linesToDraw.length) {
        this.doc.addPage()
        this.y = MARGIN_TOP
      }
    }
    this.y += 6
  }

  renderCodeBlock(node, x, width) {
    const rawText = (node.content || []).map((c) => c.text || '').join('')
    const normalized = rawText.replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
    const rawLines = normalized.split('\n')

    const padX = 12
    const padY = 10
    const innerWidth = width - padX * 2
    const style = {
      fontSize: 9,
      lineHeight: 13.8,
      isCodeBlock: true,
      color: [205, 214, 244], // #cdd6f4
    }

    const wrappedLines = []
    for (const rawLine of rawLines) {
      if (!rawLine) {
        wrappedLines.push({ tokens: [], lineHeight: style.lineHeight, fontSize: style.fontSize, color: style.color })
        continue
      }
      const pieces = splitSegmentEmojis(rawLine, {}, this.hasUnicodeFont)
      const tokens = []
      for (const piece of pieces) {
        if (piece.kind === 'emoji') {
          tokens.push({ ...piece, isSpace: false })
        } else {
          const chunks = piece.text.match(/(\s+|\S+)/g) || []
          for (const chunk of chunks) {
            tokens.push({ ...piece, text: chunk, isSpace: /^\s+$/.test(chunk) })
          }
        }
      }
      wrappedLines.push(...this.layoutTokens(tokens, innerWidth, style))
    }

    this.y += 3
    let cursor = 0
    while (cursor < wrappedLines.length) {
      this.ensureSpace(padY * 2 + style.lineHeight)
      const sliceStart = cursor
      let sliceHeight = padY * 2

      while (cursor < wrappedLines.length) {
        const lh = wrappedLines[cursor].lineHeight
        if (cursor > sliceStart && this.y + sliceHeight + lh > this.maxY) {
          break
        }
        sliceHeight += lh
        cursor++
      }

      this.doc.setFillColor(30, 30, 46) // #1e1e2e
      this.doc.roundedRect(x, this.y, width, sliceHeight, 5, 5, 'F')

      this.y += padY
      for (let i = sliceStart; i < cursor; i++) {
        this.drawLine(wrappedLines[i], x + padX, style)
      }
      this.y += padY

      if (cursor < wrappedLines.length) {
        this.doc.addPage()
        this.y = MARGIN_TOP
      }
    }
    this.y += 7
  }

  renderHorizontalRule(x, width) {
    this.ensureSpace(16)
    this.y += 7
    this.doc.setDrawColor(BORDER_RGB[0], BORDER_RGB[1], BORDER_RGB[2])
    this.doc.setLineWidth(0.9)
    this.doc.line(x, this.y, x + width, this.y)
    this.y += 9
  }

  renderBlock(node, x = MARGIN_X, width = CONTENT_WIDTH, depth = 0, styleOverrides = {}) {
    if (!node || !node.type) return

    switch (node.type) {
      case 'heading':
        this.renderHeading(node, x, width)
        break
      case 'paragraph':
        this.renderParagraph(node, x, width, styleOverrides)
        break
      case 'bulletList':
        this.renderList(node, 'bullet', x, width, depth, styleOverrides)
        break
      case 'orderedList':
        this.renderList(node, 'ordered', x, width, depth, styleOverrides)
        break
      case 'taskList':
        this.renderList(node, 'task', x, width, depth, styleOverrides)
        break
      case 'blockquote':
        this.renderBlockquote(node, x, width)
        break
      case 'codeBlock':
        this.renderCodeBlock(node, x, width)
        break
      case 'horizontalRule':
        this.renderHorizontalRule(x, width)
        break
      default:
        if (Array.isArray(node.content)) {
          for (const child of node.content) {
            this.renderBlock(child, x, width, depth, styleOverrides)
          }
        }
        break
    }
  }

  renderFooters() {
    const totalPages = this.doc.getNumberOfPages()
    const rawTitle = this.noteMeta.title || 'Untitled Note'
    const shortTitle = rawTitle.length > 52 ? rawTitle.slice(0, 49) + '...' : rawTitle
    const footerLeft = this.hasUnicodeFont
      ? `${shortTitle} · Noteroo`
      : sanitizeFallbackLatin1(`${shortTitle} - Noteroo`)

    for (let page = 1; page <= totalPages; page++) {
      this.doc.setPage(page)
      const lineY = PAGE_HEIGHT - 34
      this.doc.setDrawColor(236, 236, 240)
      this.doc.setLineWidth(0.6)
      this.doc.line(MARGIN_X, lineY, PAGE_WIDTH - MARGIN_X, lineY)

      this.doc.setFont(this.getFontFamily(false), 'normal')
      this.doc.setFontSize(8)
      this.doc.setTextColor(140, 140, 148)
      this.doc.text(footerLeft, MARGIN_X, lineY + 13)

      const pageLabel = `Page ${page} of ${totalPages}`
      const labelWidth = this.doc.getTextWidth(pageLabel)
      this.doc.text(pageLabel, PAGE_WIDTH - MARGIN_X - labelWidth, lineY + 13)
    }
  }
}

/**
 * Generates a jsPDF document instance from a Noteroo note object, preserving
 * TipTap formatting (headings, lists, checklists, quotes, code) and highlight marks.
 */
export async function buildNotePdfDocument(note, options = {}) {
  const metadata = getNoteExportMetadata(note)
  const doc = new jsPDF({ unit: 'pt', format: 'a4', compress: true })
  const hasUnicodeFont = await registerFonts(doc, options.customFonts)

  doc.setProperties({
    title: metadata.title,
    subject: metadata.categoryName || 'Noteroo Note',
    creator: 'Noteroo',
  })

  const renderer = new PdfRenderer(doc, hasUnicodeFont, {
    ...metadata,
    categoryColor: note?.category_color || null,
  })

  renderer.renderHeader()

  const contentDoc = normalizeContentToDoc(note?.content)
  if (!contentDoc.content || contentDoc.content.length === 0) {
    renderer.renderParagraph({
      type: 'paragraph',
      content: [{ type: 'text', text: '(No content)' }],
    }, MARGIN_X, CONTENT_WIDTH, { color: TEXT_MUTED_RGB, italic: true })
  } else {
    for (const block of contentDoc.content) {
      renderer.renderBlock(block)
    }
  }

  renderer.renderFooters()
  return { doc, filename: `${getSafeExportFilename(metadata.title)}.pdf` }
}

/**
 * Exports a note as a formatted .pdf file with preserved highlight marks.
 */
export async function exportNoteToPdf(note) {
  if (!note) return
  const { doc, filename } = await buildNotePdfDocument(note)
  doc.save(filename)
}
