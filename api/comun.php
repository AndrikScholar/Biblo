<?php
// Lo que comparten todos los archivos de la API: permisos para que la
// página de Vite (localhost:5173) pueda llamar a Apache (localhost),
// la sesión del usuario, la conexión a MySQL, las respuestas en JSON y la
// validación de lo que llega.

// Los avisos de PHP van al log de Apache, nunca a la respuesta: si no,
// enseñarían rutas de la computadora a quien mande datos raros.
ini_set('display_errors', '0');
header_remove('X-Powered-By');
header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');

// Biblo corre solo en esta computadora: Apache escucha en toda la red, así
// que la API no atiende a otros equipos (en la red de la escuela, por ejemplo).
if (!in_array($_SERVER['REMOTE_ADDR'] ?? '', ['127.0.0.1', '::1'], true)) {
  http_response_code(403);
  echo json_encode(['error' => 'Biblo solo acepta peticiones desde esta computadora.'], JSON_UNESCAPED_UNICODE);
  exit;
}

$origen = $_SERVER['HTTP_ORIGIN'] ?? '';
$origen_valido = (bool) preg_match('#^http://(localhost|127\.0\.0\.1):5173$#', $origen);
if ($origen_valido) {
  header("Access-Control-Allow-Origin: $origen");
  header('Access-Control-Allow-Credentials: true');
  header('Access-Control-Allow-Headers: Content-Type');
  header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
  header('Vary: Origin');
}
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') exit;

function responder($datos, $codigo = 200) {
  http_response_code($codigo);
  echo json_encode($datos, JSON_UNESCAPED_UNICODE);
  exit;
}

function fallar($mensaje, $codigo = 400) {
  responder(['error' => $mensaje], $codigo);
}

set_exception_handler(function ($e) {
  error_log($e);
  responder(['error' => 'Algo salió mal en el servidor.'], 500);
});

// Contra peticiones falsificadas desde otra página (CSRF): todo lo que
// cambia algo llega en JSON y desde la página de Biblo. Exigir JSON obliga
// al navegador a preguntar antes (CORS), y la respuesta solo autoriza a Biblo.
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
  $tipo = $_SERVER['CONTENT_TYPE'] ?? '';
  if (stripos($tipo, 'application/json') !== 0 || ($origen !== '' && !$origen_valido)) {
    fallar('Petición no permitida.', 403);
  }
}

session_set_cookie_params(['httponly' => true, 'samesite' => 'Lax']);
session_start();

// XAMPP trae MySQL con el usuario root y sin contraseña. El modo estricto
// hace que un dato que no cabe sea un error, y no se recorte en silencio.
function db() {
  static $pdo = null;
  if (!$pdo) {
    try {
      $pdo = new PDO('mysql:host=localhost;dbname=biblo;charset=utf8mb4', 'root', '', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::MYSQL_ATTR_INIT_COMMAND => "SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ENGINE_SUBSTITUTION'",
      ]);
    } catch (PDOException $e) {
      error_log($e);
      fallar('No se pudo conectar con la base de datos. ¿Está MySQL encendido en XAMPP?', 503);
    }
  }
  return $pdo;
}

// cuerpo JSON de un POST (siempre un arreglo, aunque llegue otra cosa)
function entrada() {
  $datos = json_decode(file_get_contents('php://input'), true);
  return is_array($datos) ? $datos : [];
}

// Un campo de texto: sin espacios en los bordes, sin caracteres de control
// (salvo saltos de línea donde se permiten) y con el largo de su columna.
// Devuelve null si viene vacío y no es obligatorio.
function texto($datos, $campo, $max, $etiqueta, $obligatorio = true, $multilinea = false) {
  $valor = $datos[$campo] ?? '';
  if (is_int($valor) || is_float($valor)) $valor = (string) $valor;
  if (!is_string($valor)) fallar("Revisa $etiqueta.");
  $valor = trim($valor);
  $Etiqueta = mb_strtoupper(mb_substr($etiqueta, 0, 1)) . mb_substr($etiqueta, 1);
  if ($valor === '') {
    if ($obligatorio) fallar("Falta $etiqueta.");
    return null;
  }
  $control = $multilinea ? '/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/' : '/[\x00-\x1F\x7F]/';
  if (preg_match($control, $valor)) fallar("$Etiqueta tiene caracteres no válidos.");
  if (mb_strlen($valor) > $max) fallar("$Etiqueta admite como máximo $max caracteres.");
  return $valor;
}

// Un número entero positivo (un id, una cantidad), o null si no lo es
function entero($valor) {
  $n = filter_var($valor, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
  return $n === false ? null : $n;
}

function usuario_id() {
  return $_SESSION['usuario_id'] ?? fallar('Inicia sesión para continuar.', 401);
}

// El rol se lee de la base de datos en cada petición: si se le quita el
// rol a alguien, deja de ser administrador al instante.
function requiere_admin() {
  $uid = usuario_id();
  $rol = db()->prepare('SELECT rol FROM usuarios WHERE id = ?');
  $rol->execute([$uid]);
  if ($rol->fetchColumn() !== 'admin') fallar('Solo la administración puede hacer esto.', 403);
  return $uid;
}
