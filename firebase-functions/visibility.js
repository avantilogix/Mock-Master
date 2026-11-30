import {fail} from './documents.js';

export function visibilityInput(value, fallback = true) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(422, 'Choose SHOW or HIDE.');
  return value;
}

export function registerVisibilityRoutes(api, store) {
  api.patch('/admin/published/:type/:id/visibility', async (req, res) => {
    if (!['courses', 'tests'].includes(req.params.type)) fail(404, 'Content type not found.');
    const body = req.body;
    if (!body || Object.keys(body).length !== 1 || typeof body.isVisible !== 'boolean') {
      fail(422, 'Provide an isVisible boolean.');
    }
    await store.update(req.params.type, req.params.id, body.isVisible);
    res.json({id: req.params.id, isVisible: body.isVisible});
  });
}
