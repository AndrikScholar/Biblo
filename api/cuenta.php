<?php
// GET: quién tiene la sesión abierta (o null).
// POST { accion: 'registro', nombre, email, contrasena }
//      { accion: 'entrar', email, contrasena }
//      { accion: 'salir' }
require 'comun.php';

function datos_usuario($id) {
  $consulta = db()->prepare('SELECT id, nombre, email, rol FROM usuarios WHERE id = ?');
  $consulta->execute([$id]);
  return $consulta->fetch() ?: null;
}

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
  $usuario = isset($_SESSION['usuario_id']) ? datos_usuario($_SESSION['usuario_id']) : null;
  // la cuenta ya no existe (p. ej. tras volver a importar biblo.sql)
  if (!$usuario) $_SESSION = [];
  responder($usuario);
}

$e = entrada();
$email = is_string($e['email'] ?? null) ? strtolower(trim($e['email'])) : '';
$contrasena = is_string($e['contrasena'] ?? null) ? $e['contrasena'] : '';

// Contra quien prueba contraseñas una tras otra: tras 5 fallos con un
// correo, ese correo queda bloqueado 15 minutos.
const MAX_FALLOS = 5;
const MINUTOS_BLOQUEO = 15;

function fallos_recientes($email) {
  $consulta = db()->prepare(
    'SELECT COUNT(*) FROM intentos_entrada WHERE email = ? AND creado_en > NOW() - INTERVAL ' . MINUTOS_BLOQUEO . ' MINUTE'
  );
  $consulta->execute([$email]);
  return (int) $consulta->fetchColumn();
}

switch ($e['accion'] ?? '') {
  case 'registro':
    $nombre = texto($e, 'nombre', 80, 'tu nombre');
    if (strlen($email) > 160 || !filter_var($email, FILTER_VALIDATE_EMAIL)) fallar('Ese correo no parece válido.');
    if (strlen($contrasena) < 8) fallar('La contraseña debe tener al menos 8 caracteres.');
    // bcrypt solo usa los primeros 72 bytes: más largo daría una falsa sensación de seguridad
    if (strlen($contrasena) > 72) fallar('La contraseña admite como máximo 72 caracteres.');

    $existe = db()->prepare('SELECT 1 FROM usuarios WHERE email = ?');
    $existe->execute([$email]);
    if ($existe->fetch()) fallar('Ya hay una cuenta con ese correo.', 409);

    db()->prepare('INSERT INTO usuarios (nombre, email, contrasena_hash) VALUES (?, ?, ?)')
      ->execute([$nombre, $email, password_hash($contrasena, PASSWORD_DEFAULT)]);
    session_regenerate_id(true);
    $_SESSION['usuario_id'] = (int) db()->lastInsertId();
    responder(datos_usuario($_SESSION['usuario_id']), 201);

  case 'entrar':
    if ($email === '' || strlen($email) > 160) fallar('Correo o contraseña incorrectos.', 401);
    if (fallos_recientes($email) >= MAX_FALLOS) {
      fallar('Demasiados intentos fallidos con este correo. Espera ' . MINUTOS_BLOQUEO . ' minutos y vuelve a intentarlo.', 429);
    }
    $consulta = db()->prepare('SELECT id, contrasena_hash FROM usuarios WHERE email = ?');
    $consulta->execute([$email]);
    $fila = $consulta->fetch();
    if (!$fila || !password_verify($contrasena, $fila['contrasena_hash'])) {
      db()->prepare('INSERT INTO intentos_entrada (email) VALUES (?)')->execute([$email]);
      fallar('Correo o contraseña incorrectos.', 401);
    }
    db()->prepare('DELETE FROM intentos_entrada WHERE email = ?')->execute([$email]);
    session_regenerate_id(true);
    $_SESSION['usuario_id'] = (int) $fila['id'];
    responder(datos_usuario($fila['id']));

  case 'salir':
    $_SESSION = [];
    session_destroy();
    responder(null);
}

fallar('Acción desconocida.');
