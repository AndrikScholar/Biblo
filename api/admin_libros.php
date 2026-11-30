<?php
// Gestión del catálogo (solo administración).
// GET: todos los libros con todos sus campos.
// POST { accion: 'guardar', libro: {...} }: crea (sin id) o edita (con id).
// POST { accion: 'eliminar', id }
require 'comun.php';
requiere_admin();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
  $libros = db()->query('SELECT * FROM libros ORDER BY orden')->fetchAll();
  foreach ($libros as &$l) {
    $l['precio'] = (float) $l['precio'];
    $l['stock'] = (int) $l['stock'];
  }
  responder($libros);
}

$e = entrada();

if (($e['accion'] ?? '') === 'eliminar') {
  $usado = db()->prepare('SELECT 1 FROM detalle_pedido WHERE libro_id = ? LIMIT 1');
  $id = is_string($e['id'] ?? null) ? $e['id'] : '';
  $usado->execute([$id]);
  if ($usado->fetch()) {
    fallar('Este libro ya aparece en pedidos y borrarlo rompería su historial. Para dejar de venderlo, pon su stock en 0.', 409);
  }
  db()->prepare('DELETE FROM libros WHERE id = ?')->execute([$id]);
  responder(null);
}

if (($e['accion'] ?? '') !== 'guardar') fallar('Acción desconocida.');

$l = is_array($e['libro'] ?? null) ? $e['libro'] : [];

// cada campo con el largo de su columna en database/biblo.sql
$titulo = texto($l, 'titulo', 120, 'el título');
$signatura = texto($l, 'signatura', 20, 'la signatura (p. ej. X-666 · CIP)');
$descripcion = texto($l, 'descripcion', 4000, 'la sinopsis', true, true);
$autor = texto($l, 'autor', 120, 'el autor', false);
$anio = texto($l, 'anio', 20, 'el año', false);
$procedencia = texto($l, 'procedencia', 120, 'la procedencia', false);
$cita = texto($l, 'cita', 1000, 'la cita', false, true);
// la portada es una imagen de /covers o una dirección web, nada más
$portada = texto($l, 'portada', 200, 'la portada', false);
if ($portada !== null && !preg_match('#^(/covers/[\w.-]+|https?://\S+)$#', $portada)) {
  fallar('La portada va como /covers/archivo.jpg o como una dirección https://.');
}
if (!in_array($l['genero'] ?? '', ['terror', 'fantasía', 'aventura'], true)) fallar('Elige un género.');
if (!in_array($l['estante'] ?? '', ['a', 'b'], true)) fallar('Elige la estantería A o B.');
$precio = filter_var($l['precio'] ?? null, FILTER_VALIDATE_FLOAT);
if ($precio === false || $precio < 0 || $precio > 99999.99) fallar('El precio va de $0 a $99,999.99.');
$stock = filter_var($l['stock'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 0, 'max_range' => 100000]]);
if ($stock === false) fallar('El stock es un número entero de 0 a 100,000.');

$datos = [
  $l['estante'], $l['genero'], $titulo, $autor, $anio, $procedencia,
  $signatura, $portada, round($precio, 2), $descripcion, $cita, $stock,
];

if (!empty($l['id']) && is_string($l['id'])) {
  $editar = db()->prepare(
    'UPDATE libros SET estante = ?, genero = ?, titulo = ?, autor = ?, anio = ?, procedencia = ?,
                       signatura = ?, portada = ?, precio = ?, descripcion = ?, cita = ?, stock = ?
     WHERE id = ?'
  );
  $editar->execute([...$datos, $l['id']]);
  responder(['id' => $l['id']]);
}

// libro nuevo: el id sale del título ("La Odisea" → "la-odisea") y va al final del estante
$base = trim(preg_replace('/[^a-z0-9]+/', '-', strtolower(strtr($titulo, [
  'á' => 'a', 'é' => 'e', 'í' => 'i', 'ó' => 'o', 'ú' => 'u', 'ü' => 'u', 'ñ' => 'n',
  'Á' => 'a', 'É' => 'e', 'Í' => 'i', 'Ó' => 'o', 'Ú' => 'u', 'Ü' => 'u', 'Ñ' => 'n',
]))), '-') ?: 'libro';
$base = substr($base, 0, 34);
$id = $base;
$existe = db()->prepare('SELECT 1 FROM libros WHERE id = ?');
for ($n = 2; $existe->execute([$id]) && $existe->fetch(); $n++) $id = "$base-$n";

db()->prepare(
  'INSERT INTO libros (estante, genero, titulo, autor, anio, procedencia, signatura, portada, precio,
                       descripcion, cita, stock, id, orden)
   SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(MAX(orden), 0) + 1 FROM libros'
)->execute([...$datos, $id]);
responder(['id' => $id], 201);
