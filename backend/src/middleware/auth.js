async function getAuthenticatedUser(pool, request, response) {
  if (!request.session?.userId) {
    response.status(401).json({ error: "Authentication required." });
    return null;
  }

  const [rows] = await pool.execute(
    "SELECT id, email FROM developer_account WHERE id = ? LIMIT 1",
    [request.session.userId],
  );

  const user = rows[0];

  if (!user) {
    response.status(401).json({ error: "Authentication required." });
    return null;
  }

  return user;
}

function requireDeveloper(pool) {
  return async (request, response, next) => {
    try {
      const user = await getAuthenticatedUser(pool, request, response);

      if (!user) return;

      request.developer = user;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

module.exports = {
  getAuthenticatedUser,
  requireDeveloper,
};
