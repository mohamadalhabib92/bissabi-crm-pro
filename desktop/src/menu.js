/** Menus natifs macOS (rôles système). Aucune commande n'efface le CRM. */
function menuTemplate() {
  return [
    { role: 'appMenu' },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
}

module.exports = { menuTemplate };
