"""Cœur PUR de l'importeur Unreal Terraloom : aucune dépendance au module ``unreal``.

Lecture et contrôle du World Package (JSON strict, zip, chemins, SHA-256, PNG, R16, GLB),
conversions vers l'espace d'Unreal, plan d'import complet. Testé hors de l'éditeur par
importers/unreal/tests/ (Python 3.9 et plus, celui d'Unreal 5.3 compris).
"""
