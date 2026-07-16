# Colección de Postman

Entregable del Ejercicio 4. Dos archivos:

| Archivo | Qué es |
|---|---|
| `fintech.postman_collection.json` | La colección |
| `fintech.postman_environment.json` | El entorno con `baseUrl` y los tokens |

## Usarla

1. Levanta el stack: `npm run stack:up`
2. En Postman: **Import** → arrastra los dos archivos
3. Arriba a la derecha, selecciona el entorno **Fintech local**
4. Corre **Registra un usuario** y ya está: el resto de peticiones van autenticadas

**No hay que copiar tokens a mano.** El registro y el login guardan el `accessToken`
en el entorno, y la colección lo inyecta como bearer en todas las peticiones que lo
necesitan. El refresh es rotativo, así que al correrlo también actualiza el token
guardado.

Cada corrida de **Registra un usuario** genera un email y documento nuevos con un
timestamp. Sin eso la colección sólo funcionaría la primera vez: la segunda
chocaría con el `UNIQUE` del email y devolvería `409`, y parecería rota.

## Desde la terminal

```bash
npm run postman:run     # la corre entera con newman
```

```
✓ 201 Created
✓ devuelve tokens
✓ no filtra el hash de la contraseña
✓ 200 OK
✓ es el usuario del token
...
assertions: 10 · failures: 0
```

## Regenerarla

```bash
npm run postman     # exporta el openapi del gateway y regenera la colección
```

La colección **se genera desde el OpenAPI**, no se escribe a mano. Una colección
escrita a mano se desincroniza del código en cuanto alguien añade un endpoint, y
nadie se entera hasta que quien la abre se encuentra con que no funciona. Aquí la
fuente de verdad son los decoradores `@ApiProperty` de los DTOs.

Lo que el conversor no sabe hacer y añade `scripts/generate-postman.js`: la captura
automática del token, los datos de ejemplo únicos por corrida, y los tests de cada
petición.

## Estado

Ahora mismo cubre los 5 endpoints de `auth`. Las peticiones de wallets,
transacciones y créditos aparecerán solas al regenerar, conforme se implementen.
