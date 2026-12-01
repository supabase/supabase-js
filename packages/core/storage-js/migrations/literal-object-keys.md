# Literal object keys

**Since:** the release containing this fix
**Applies to:** callers that percent-encode object paths before passing them to Storage methods.

Storage methods now encode object keys when constructing request URLs. Pass the
literal object name, including folder prefixes supplied through `from()`.

If you previously passed `price%20list.txt` to address `price list.txt`, remove the
pre-encoding at the call site:

```ts
// Before
await storage.from('documents').download('price%20list.txt')

// After
await storage.from('documents').download('price list.txt')
```

Existing objects do not need to be renamed. The service still decides which
characters are valid in object names.
