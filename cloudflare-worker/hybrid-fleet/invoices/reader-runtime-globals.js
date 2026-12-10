// PDF.js creates an identity matrix at module evaluation time, even
// when only getTextContent() is used. Refuse actual canvas transforms
// rather than silently pretending to implement browser rendering.
if (typeof globalThis.DOMMatrix==='undefined') {
  globalThis.DOMMatrix=class TextOnlyIdentityMatrix {
    constructor(init) {
      if (init!==undefined) throw new Error('invoice_rendering_not_supported');
      this.a=1; this.b=0; this.c=0; this.d=1; this.e=0; this.f=0;
      this.is2D=true; this.isIdentity=true;
    }
  };
}
