<?php
// GET: las direcciones del usuario, la predeterminada primero.
// POST: guarda una nueva (la primera queda como predeterminada).
require 'comun.php';
$uid = usuario_id();

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
  $consulta = db()->prepare(
    'SELECT * FROM direcciones WHERE usuario_id = ? ORDER BY predeterminada DESC, id DESC'
  );
  $consulta->execute([$uid]);
  responder($consulta->fetchAll());
}

$e = entrada();
$d = [
  'destinatario' => texto($e, 'destinatario', 120, 'el nombre de quien recibe'),
  'calle' => texto($e, 'calle', 120, 'la calle'),
  'num_exterior' => texto($e, 'num_exterior', 10, 'el número exterior'),
  'num_interior' => texto($e, 'num_interior', 10, 'el número interior', false),
  'colonia' => texto($e, 'colonia', 80, 'la colonia'),
  'ciudad' => texto($e, 'ciudad', 80, 'la ciudad'),
  'estado' => texto($e, 'estado', 40, 'el estado'),
  'referencias' => texto($e, 'referencias', 200, 'las referencias', false),
];
$cp = texto($e, 'codigo_postal', 5, 'el código postal');
if (!preg_match('/^\d{5}$/', $cp)) fallar('El código postal tiene 5 dígitos.');
$telefono = preg_replace('/\D/', '', texto($e, 'telefono', 20, 'el teléfono'));
if (strlen($telefono) !== 10) fallar('El teléfono tiene 10 dígitos.');

$cuantas = db()->prepare('SELECT COUNT(*) FROM direcciones WHERE usuario_id = ?');
$cuantas->execute([$uid]);

db()->prepare(
  'INSERT INTO direcciones (usuario_id, destinatario, calle, num_exterior, num_interior, colonia,
                            codigo_postal, ciudad, estado, telefono, referencias, predeterminada)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
)->execute([
  $uid, $d['destinatario'], $d['calle'], $d['num_exterior'], $d['num_interior'],
  $d['colonia'], $cp, $d['ciudad'], $d['estado'], $telefono,
  $d['referencias'], $cuantas->fetchColumn() == 0 ? 1 : 0,
]);

$nueva = db()->prepare('SELECT * FROM direcciones WHERE id = ?');
$nueva->execute([db()->lastInsertId()]);
responder($nueva->fetch(), 201);
