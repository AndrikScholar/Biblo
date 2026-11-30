// Comprobante de pago en PDF, compuesto como el colofón de un libro antiguo:
// la marca del impresor (el búho), tipografía centrada, filetes dobles y la
// rúbrica en rojo para lo que importa. Se arma en el navegador con jsPDF (que
// se carga solo cuando alguien pide un comprobante) a partir de lo que guarda
// la base de datos, no de lo que había en el carrito.
//
// Usa las mismas letras que la página (IM Fell English, Alegreya y Courier
// Prime). @fontsource las trae en WOFF y jsPDF solo lee TTF: un WOFF es un TTF
// con cada tabla comprimida aparte, así que se descomprime aquí mismo.

import { api } from './api'
import { formatPrice } from './data/books'
import fellUrl from '@fontsource/im-fell-english/files/im-fell-english-latin-400-normal.woff?url'
import fellItalicUrl from '@fontsource/im-fell-english/files/im-fell-english-latin-400-italic.woff?url'
import alegreyaUrl from '@fontsource/alegreya/files/alegreya-latin-400-normal.woff?url'
import alegreyaItalicUrl from '@fontsource/alegreya/files/alegreya-latin-400-italic.woff?url'
import alegreyaBoldUrl from '@fontsource/alegreya/files/alegreya-latin-700-normal.woff?url'
import courierUrl from '@fontsource/courier-prime/files/courier-prime-latin-400-normal.woff?url'

// la paleta de Biblo (src/index.css) y el rojo de rúbrica que ya usa la página
const PAPER = '#f8f2e6'
const DEEP = '#3e2f20'
const INK = '#5b4630'
const FAINT = '#ab9c84'
const RUBRIC = '#8f2a1e'

const FONTS = [
  ['fell.ttf', 'Fell', 'normal', fellUrl],
  ['fell-italic.ttf', 'Fell', 'italic', fellItalicUrl],
  ['alegreya.ttf', 'Alegreya', 'normal', alegreyaUrl],
  ['alegreya-italic.ttf', 'Alegreya', 'italic', alegreyaItalicUrl],
  ['alegreya-bold.ttf', 'Alegreya', 'bold', alegreyaBoldUrl],
  ['courier-prime.ttf', 'CourierPrime', 'normal', courierUrl],
]
// si algo falla al preparar las letras, el comprobante sale igual con las de PDF
const FALLBACK = { Fell: 'times', Alegreya: 'times', CourierPrime: 'courier' }

const SHIPPING = {
  en_preparacion: 'en preparación',
  enviado: 'en camino',
  entregado: 'entregado',
}

// --- fechas: "2026-11-30 22:31:05" o "2026-12-03" → Date local, sin desfase de zona
function toDate(value) {
  const [y, m, d, h = 0, min = 0] = value.split(/[- :T]/).map(Number)
  return new Date(y, m - 1, d, h, min)
}
const day = (d) => d.toLocaleDateString('es-MX', { day: 'numeric', month: 'long', year: 'numeric' })
const hour = (d) => d.toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit' })
const weekday = (d) => d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1)
const folio = (id) => `BIB-${String(id).padStart(6, '0')}`
// Intl separa "a. m." con espacios finos que estas letras no traen
const clean = (s) => String(s).replace(/[  ]/g, ' ')

// --- WOFF → TTF
async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function woffToTtf(buffer) {
  const v = new DataView(buffer)
  const n = v.getUint16(12)
  const tables = Array.from({ length: n }, (_, i) => {
    const o = 44 + i * 20
    return { tag: v.getUint32(o), offset: v.getUint32(o + 4), comp: v.getUint32(o + 8), orig: v.getUint32(o + 12), sum: v.getUint32(o + 16) }
  })
  const data = await Promise.all(
    tables.map((t) => {
      const raw = new Uint8Array(buffer, t.offset, t.comp)
      return t.comp < t.orig ? inflate(raw) : raw
    })
  )
  let size = 12 + 16 * n
  const at = data.map((d) => {
    const start = size
    size += (d.length + 3) & ~3
    return start
  })
  const out = new Uint8Array(size)
  const w = new DataView(out.buffer)
  let pow = 1
  let log = 0
  while (pow * 2 <= n) {
    pow *= 2
    log++
  }
  w.setUint32(0, v.getUint32(4))
  w.setUint16(4, n)
  w.setUint16(6, pow * 16)
  w.setUint16(8, log)
  w.setUint16(10, n * 16 - pow * 16)
  tables.forEach((t, i) => {
    const o = 12 + i * 16
    w.setUint32(o, t.tag)
    w.setUint32(o + 4, t.sum)
    w.setUint32(o + 8, at[i])
    w.setUint32(o + 12, data[i].length)
    out.set(data[i], at[i])
  })
  return out
}

function toBase64(bytes) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

let fontsReady = null
function loadFonts() {
  fontsReady ??= Promise.all(
    FONTS.map(async ([file, family, style, url]) => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`No se pudo cargar ${file}`)
      return { file, family, style, data: toBase64(await woffToTtf(await res.arrayBuffer())) }
    })
  ).catch((err) => {
    fontsReady = null
    throw err
  })
  return fontsReady
}

// Busca el pedido en la API y descarga su comprobante
export async function downloadReceiptFor(orderId, user) {
  const orders = await api('pedidos.php')
  const order = orders.find((o) => o.id === orderId)
  if (!order || order.estado_pago !== 'pagado') throw new Error('Ese pedido todavía no tiene un pago aprobado.')
  await downloadReceipt(order, user)
}

export async function downloadReceipt(order, user) {
  const [{ jsPDF }, fonts] = await Promise.all([import('jspdf'), loadFonts().catch(() => null)])
  const doc = new jsPDF({ unit: 'mm', format: 'letter' })
  if (fonts) {
    for (const f of fonts) {
      doc.addFileToVFS(f.file, f.data)
      doc.addFont(f.file, f.family, f.style)
    }
  }

  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const M = 38 // la caja de texto: estrecha y centrada, como la de un libro
  const R = W - M
  const CX = W / 2
  const BOTTOM = H - 41 // lo de abajo es para el pie
  let y = 0

  doc.setProperties({
    title: `Comprobante de pago del pedido nº ${order.id}`,
    subject: 'Comprobante de pago de Biblo',
    author: 'Biblo, la biblioteca viva',
  })

  // --- utilidades de composición
  const set = (family, style, size, color = INK) => {
    if (fonts) doc.setFont(family, style)
    else doc.setFont(FALLBACK[family], style === 'italic' ? 'italic' : style === 'bold' ? 'bold' : 'normal')
    doc.setFontSize(size)
    doc.setTextColor(color)
  }
  const width = (s, space = 0) => doc.getTextWidth(clean(s)) + space * Math.max(0, clean(s).length - 1)
  const write = (s, x, at, align = 'left', space = 0) => {
    const str = clean(s)
    const w = width(str, space)
    const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x
    doc.text(str, left, at, space ? { charSpace: space } : undefined)
  }
  // se parte con los espacios duros intactos (no corta «C. P. 80000») y se limpian al escribir
  const wrap = (s, max) => doc.splitTextToSize(String(s).replace(/ /g, ' '), max)
  const rule = (x1, x2, at, lw = 0.25, color = INK) => {
    doc.setDrawColor(color)
    doc.setLineWidth(lw)
    doc.line(x1, at, x2, at)
  }
  // filete doble: grueso arriba, fino abajo
  const doubleRule = (x1, x2, at) => {
    rule(x1, x2, at, 0.7, DEEP)
    rule(x1, x2, at + 1.2, 0.2, DEEP)
  }
  // filete con un rombo de rúbrica en el centro
  const divider = (at) => {
    rule(CX - 34, CX - 4, at, 0.2)
    rule(CX + 4, CX + 34, at, 0.2)
    doc.setFillColor(RUBRIC)
    doc.lines([[1.7, 1.7], [-1.7, 1.7], [-1.7, -1.7]], CX, at - 1.7, [1, 1], 'F', true)
  }
  // puntos guía alineados a una rejilla común, para que las columnas casen
  const leaders = (x1, x2, at) => {
    const step = 1.6
    doc.setFillColor(FAINT)
    for (let x = Math.ceil((x1 + 1.5) / step) * step; x < x2 - 1.5; x += step) doc.circle(x, at - 0.6, 0.16, 'F')
  }
  // la marca del impresor: el búho de Biblo (src/components/Icons.jsx, viewBox de 64)
  const owl = (cx, cy, size, color) => {
    const s = size / 64
    const X = (u) => cx + (u - 32) * s
    const Y = (u) => cy + (u - 32) * s
    doc.setDrawColor(color)
    doc.setFillColor(color)
    doc.setLineWidth(2.4 * s)
    doc.setLineJoin('round')
    doc.setLineCap('round')
    doc.circle(X(22), Y(27), 9 * s, 'S')
    doc.circle(X(42), Y(27), 9 * s, 'S')
    doc.circle(X(22), Y(27), 2.6 * s, 'F')
    doc.circle(X(42), Y(27), 2.6 * s, 'F')
    doc.lines([[1, 5], [1, -5]], X(31), Y(30), [s, s], 'S')
    doc.lines([[2, -8, 8, -12, 20, -12], [12, 0, 18, 4, 20, 12]], X(12), Y(20), [s, s], 'S')
    doc.lines([[6, 6, 30, 6, 36, 0], [-2, 10, -10, 15, -18, 15], [-8, 0, -16, -5, -18, -15]], X(14), Y(40), [s, s], 'S', true)
    doc.setLineCap('butt')
  }
  // el papel y el marco de filetes de cada página
  const page = () => {
    doc.setFillColor(PAPER)
    doc.rect(0, 0, W, H, 'F')
    doc.setDrawColor(DEEP)
    doc.setLineWidth(0.8)
    doc.rect(11, 11, W - 22, H - 22, 'S')
    doc.setLineWidth(0.2)
    doc.rect(12.8, 12.8, W - 25.6, H - 25.6, 'S')
  }
  // si no cabe lo que sigue, página nueva con su cabecera corta
  const room = (h) => {
    if (y + h <= BOTTOM) return
    doc.addPage()
    page()
    set('Fell', 'italic', 10.5, INK)
    write(`Biblo · comprobante del pedido nº ${order.id}, continuación`, CX, 24, 'center')
    rule(CX - 34, CX + 34, 27.5, 0.2)
    y = 38
  }

  page()

  // --- portada del comprobante
  owl(CX, 25, 13, DEEP)
  set('Fell', 'normal', 28, DEEP)
  write('BIBLO', CX, 44.5, 'center', 2.2)
  set('Fell', 'italic', 12, INK)
  write('La biblioteca viva', CX, 51, 'center')
  doubleRule(M, R, 55.5)
  set('Alegreya', 'normal', 9.5, DEEP)
  write('COMPROBANTE DE PAGO', CX, 63, 'center', 1.1)
  set('Alegreya', 'italic', 10.5, INK)
  write(`Pedido nº ${order.id} del ${day(toDate(order.creado_en))}, folio ${folio(order.id)}`, CX, 68.5, 'center')

  // --- el pago, en rojo de rúbrica
  set('Fell', 'normal', 24, RUBRIC)
  write('Pago completado', CX, 82.5, 'center')
  set('Alegreya', 'normal', 11.5, INK)
  const when = order.pago?.creado_en ? toDate(order.pago.creado_en) : null
  const who = user?.nombre ? (user.email ? `${user.nombre} (${user.email})` : user.nombre) : order.destinatario
  const card = order.pago ? `${order.pago.marca} terminada en ${order.pago.ultimos4}` : 'tarjeta'
  const paid = when
    ? `${who} lo pagó el ${day(when)}, a las ${hour(when)}, con ${card}.`
    : `${who} lo pagó con ${card}.`
  const paidLines = wrap(paid, 120)
  paidLines.forEach((l, i) => write(l, CX, 89.5 + i * 5.3, 'center'))
  y = 89.5 + paidLines.length * 5.3 + 2.5

  // --- los volúmenes (el título no se queda solo al pie de una página)
  room(40)
  divider(y)
  y += 9
  set('Fell', 'italic', 14, DEEP)
  write('Los volúmenes', CX, y, 'center')
  y += 8

  let subtotal = 0
  order.libros.forEach((l) => {
    const unit = Number(l.precio_unitario)
    const sum = unit * l.cantidad
    subtotal += sum
    set('Alegreya', 'italic', 12.5, DEEP)
    const title = wrap(l.titulo, R - M - 42)
    const h = title.length * 5.6 + 7.5
    room(h)
    title.forEach((line, k) => write(line, M, y + k * 5.6))
    const last = y + (title.length - 1) * 5.6
    const amount = formatPrice(sum)
    set('Alegreya', 'normal', 11.5, DEEP)
    write(amount, R, last, 'right')
    const amountW = width(amount)
    set('Alegreya', 'italic', 12.5)
    leaders(M + width(title[title.length - 1]), R - amountW, last)

    // segunda línea: autor y signatura a la izquierda, ejemplares a la derecha
    const sub = last + 4.9
    let x = M
    if (l.autor) {
      set('Alegreya', 'normal', 9.5, INK)
      write(l.autor, x, sub)
      x += width(l.autor) + 4
    }
    if (l.signatura) {
      set('CourierPrime', 'normal', 8.5, INK)
      write(l.signatura, x, sub)
    }
    set('Alegreya', 'normal', 9.5, INK)
    write(`${l.cantidad} ${l.cantidad === 1 ? 'ejemplar' : 'ejemplares'} a ${formatPrice(unit)}`, R, sub, 'right')
    y = sub + 7.8
  })

  // --- las cuentas
  room(30)
  const TL = M + 62
  rule(TL, R, y - 3.8, 0.2)
  y += 2.2
  const sums = [
    ['Subtotal', formatPrice(subtotal)],
    ['Envío', 'sin costo'],
    ['IVA (los libros tienen tasa 0 %)', formatPrice(0)],
  ]
  for (const [k, v] of sums) {
    set('Alegreya', 'normal', 10.5, INK)
    write(k, TL, y)
    const kw = width(k)
    write(v, R, y, 'right')
    leaders(TL + kw, R - width(v), y)
    y += 5.5
  }
  doubleRule(TL, R, y - 2)
  y += 6.5
  set('Fell', 'italic', 15, DEEP)
  write('Total pagado', TL, y)
  set('Alegreya', 'bold', 14, DEEP)
  write(formatPrice(order.total), R, y, 'right')
  y += 6.5

  // --- la entrega: adónde y cuándo, en dos columnas centradas
  const colW = (R - M - 12) / 2
  const leftC = M + colW / 2
  const rightC = R - colW / 2
  // la dirección en sus renglones de sobre, sin partir el código postal
  const street = order.num_interior
    ? `${order.calle} ${order.num_exterior}, int. ${order.num_interior}`
    : `${order.calle} ${order.num_exterior}`
  const phone = /^\d{10}$/.test(order.telefono)
    ? order.telefono.replace(/(\d{3})(\d{3})(\d{4})/, '$1 $2 $3')
    : order.telefono
  const shipTo = [
    ['Alegreya', 'bold', 10.5, DEEP, order.destinatario],
    ['Alegreya', 'normal', 10.5, INK, street],
    ['Alegreya', 'normal', 10.5, INK, `${order.colonia}, C. P. ${order.codigo_postal}`],
    ['Alegreya', 'normal', 10.5, INK, `${order.ciudad}, ${order.estado}`],
    ['Alegreya', 'normal', 10.5, INK, `Tel. ${phone}`],
  ]
  if (order.referencias) shipTo.push(['Alegreya', 'italic', 9.5, INK, `Referencias: ${order.referencias}`])
  const arrives = [
    // «Jueves, 3 de diciembre» en un renglón y el año debajo, no partido al azar
    ...(order.entrega_estimada
      ? [
          ['Fell', 'normal', 17, DEEP, capital(weekday(toDate(order.entrega_estimada)).replace(/ de \d{4}$/, ''))],
          ['Fell', 'normal', 13, DEEP, `de ${toDate(order.entrega_estimada).getFullYear()}`],
        ]
      : [['Fell', 'normal', 17, DEEP, 'Por confirmar']]),
    ['Alegreya', 'italic', 9.5, INK, 'Envío estándar a domicilio, sin costo.'],
    ['Alegreya', 'italic', 9.5, INK, `Estado del envío: ${SHIPPING[order.estado_envio] ?? 'en preparación'}.`],
  ]
  const lead = (family) => (family === 'Fell' ? 0.4 : 0.47) // interlineado en mm por punto
  const measure = (rows) =>
    rows.reduce((h, [family, style, size, , text]) => {
      set(family, style, size)
      return h + wrap(text, colW).length * size * lead(family) + 0.8
    }, 6.5)
  room(Math.max(measure(shipTo), measure(arrives)) + 8.5)
  divider(y)
  y += 8.5
  const column = (cx, title, rows) => {
    let cy = y
    set('Fell', 'italic', 12.5, DEEP)
    write(title, cx, cy, 'center')
    cy += 6.5
    for (const [family, style, size, color, text] of rows) {
      set(family, style, size, color)
      for (const line of wrap(text, colW)) {
        write(line, cx, cy, 'center')
        cy += size * lead(family)
      }
      cy += 0.8
    }
    return cy
  }
  y = Math.max(column(leftC, 'Se envía a', shipTo), column(rightC, 'Llegará, según lo previsto, el', arrives))

  // --- el colofón, al pie de cada página
  const n = new Date()
  const issued = `${day(n)}, ${hour(n)}`
  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p)
    divider(H - 37.5)
    set('Alegreya', 'italic', 9, INK)
    wrap(
      'Biblo es una tienda de demostración, hecha como proyecto escolar: no se cobró nada de verdad y de la tarjeta solo se guardaron la marca y los cuatro últimos dígitos. Este comprobante no es una factura fiscal (CFDI).',
      128
    ).forEach((l, i) => write(l, CX, H - 31 + i * 4.3, 'center'))
    set('CourierPrime', 'normal', 7.5, INK)
    write(`Emitido el ${issued}, folio ${folio(order.id)}, página ${p} de ${pages}`, CX, H - 18.5, 'center')
  }

  doc.save(`Biblo-comprobante-pedido-${order.id}.pdf`)
}
