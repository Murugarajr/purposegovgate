-- Roles are shared by every database in the cluster, so they are not dropped. Only this database's grants are removed.
REVOKE USAGE ON SCHEMA pgg FROM pgg_app, pgg_operator;
