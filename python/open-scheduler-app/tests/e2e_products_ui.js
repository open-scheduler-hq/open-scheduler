// The e2e products' UI module (tests/e2e_products.py): the board's page, an element of the plugin's own.
class ShelfBoard extends HTMLElement {
  connectedCallback() {
    this.textContent = 'The board, drawn by the plugin.';
  }
}

export default {
  name: 'shelf',
  register() {
    if (!customElements.get('shelf-board')) customElements.define('shelf-board', ShelfBoard);
  },
};
