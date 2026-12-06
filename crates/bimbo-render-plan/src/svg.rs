use std::fmt::Write as _;

use bimbo_schema::{
    dist2, polygon_area, transform_point3, transform_point3_by_placement3, Aabb2, BimboModel,
    ColumnEntity, CoveringEntity, CoveringSurface, CurtainWallEntity, Entity, EntityType,
    FamilyInstanceEntity, FootingEntity, FootingGeometry, GridAxisEntity, HostPlacement,
    MassEntity, MassForm, MepNodeEntity, MepNodeKind, MepSegmentEntity, MepSegmentKind,
    MepSystemEntity, ModelIndex, OpeningEntity, OpeningKind, OpeningPlacement, Placement2, Point2,
    Polygon2, RailingEntity, RailingSource, RampEntity, RampPart, ShaftEntity, SiteElementEntity,
    SiteGeometry, SlabEntity, SpaceEntity, StairEntity, StairPart, StoreyEntity, StoreyKind,
    TerrainEntity, WallEntity, WallSide, EPS,
};

use crate::mesh::space_function_color;
use crate::types::{RenderError, SvgOptions};

struct SvgViewport {
    world_min_x: f64,
    world_max_y: f64,
    offset_x: f64,
    offset_y: f64,
    scale: f64,
    width_px: f64,
    height_px: f64,
}

impl SvgViewport {
    fn from_bounds(bounds: Aabb2, opts: &SvgOptions) -> Self {
        let width_px = f64::from(opts.width_px.max(100));
        let height_px = f64::from(opts.height_px.max(100));
        let margin_m = if opts.margin_m.is_finite() && opts.margin_m >= 0.0 {
            opts.margin_m
        } else {
            2.0
        };

        let mut min_x = bounds.min[0];
        let mut max_x = bounds.max[0];
        let mut min_y = bounds.min[1];
        let mut max_y = bounds.max[1];

        if max_x - min_x < 1e-3 {
            min_x -= 0.5;
            max_x += 0.5;
        }
        if max_y - min_y < 1e-3 {
            min_y -= 0.5;
            max_y += 0.5;
        }

        let world_min_x = min_x - margin_m;
        let world_max_x = max_x + margin_m;
        let world_min_y = min_y - margin_m;
        let world_max_y = max_y + margin_m;

        let world_w = (world_max_x - world_min_x).max(1e-3);
        let world_h = (world_max_y - world_min_y).max(1e-3);

        let pad_top = 48.0_f64.min(height_px * 0.2);
        let pad_bottom = 42.0_f64.min(height_px * 0.2);
        let pad_side = 24.0_f64.min(width_px * 0.1);

        let avail_w = (width_px - 2.0 * pad_side).max(1.0);
        let avail_h = (height_px - pad_top - pad_bottom).max(1.0);

        let scale = (avail_w / world_w).min(avail_h / world_h);
        let offset_x = pad_side + 0.5 * (avail_w - world_w * scale);
        let offset_y = pad_top + 0.5 * (avail_h - world_h * scale);

        Self {
            world_min_x,
            world_max_y,
            offset_x,
            offset_y,
            scale,
            width_px,
            height_px,
        }
    }

    fn project(&self, p: Point2) -> [f64; 2] {
        let sx = self.offset_x + (p[0] - self.world_min_x) * self.scale;
        let sy = self.offset_y + (self.world_max_y - p[1]) * self.scale;
        [sx, sy]
    }
}

pub fn render_storey_svg(
    model: &BimboModel,
    storey_id: &str,
    opts: &SvgOptions,
) -> Result<String, RenderError> {
    let index = ModelIndex::build(model);
    let Some(Entity::Storey(storey)) = index.get(storey_id) else {
        return Err(RenderError::StoreyNotFound(storey_id.to_owned()));
    };

    let mut slabs: Vec<&SlabEntity> = Vec::new();
    let mut walls: Vec<&WallEntity> = Vec::new();
    let mut spaces: Vec<&SpaceEntity> = Vec::new();
    let mut columns: Vec<&ColumnEntity> = Vec::new();
    let mut stairs: Vec<&StairEntity> = Vec::new();
    let mut ramps: Vec<&RampEntity> = Vec::new();
    let mut curtain_walls: Vec<&CurtainWallEntity> = Vec::new();
    let mut footings: Vec<&FootingEntity> = Vec::new();
    let mut railings: Vec<&RailingEntity> = Vec::new();
    let mut family_instances: Vec<&FamilyInstanceEntity> = Vec::new();
    let mut coverings: Vec<&CoveringEntity> = Vec::new();
    let mut masses: Vec<&MassEntity> = Vec::new();

    for child in index.children_of(storey.id.as_str()) {
        match child {
            Entity::Slab(s) => slabs.push(s),
            Entity::Wall(w) => walls.push(w),
            Entity::Space(sp) => spaces.push(sp),
            Entity::Column(c) => columns.push(c),
            Entity::Stair(st) => stairs.push(st),
            Entity::Ramp(rm) => ramps.push(rm),
            Entity::CurtainWall(cw) => curtain_walls.push(cw),
            Entity::Footing(ft) => footings.push(ft),
            Entity::Railing(rl) => railings.push(rl),
            Entity::FamilyInstance(fi) => family_instances.push(fi),
            Entity::Covering(cv) => coverings.push(cv),
            Entity::Mass(ms) => masses.push(ms),
            _ => {}
        }
    }

    let terrains: Vec<&TerrainEntity> = if storey.kind == StoreyKind::Ground {
        index
            .entities_of_type(EntityType::Terrain)
            .iter()
            .filter_map(|e| match e {
                Entity::Terrain(t) => Some(t),
                _ => None,
            })
            .collect()
    } else {
        Vec::new()
    };
    let site_elements: Vec<&SiteElementEntity> = if storey.kind == StoreyKind::Ground {
        index
            .entities_of_type(EntityType::SiteElement)
            .iter()
            .filter_map(|e| match e {
                Entity::SiteElement(se) => Some(se),
                _ => None,
            })
            .collect()
    } else {
        Vec::new()
    };

    let shafts: Vec<&ShaftEntity> = index
        .shafts_intersecting_storey(storey_id)
        .into_iter()
        .filter_map(|e| match e {
            Entity::Shaft(s) => Some(s),
            _ => None,
        })
        .collect();

    let grid_axes: Vec<&GridAxisEntity> = storey
        .parent
        .as_deref()
        .map(|parent_id| {
            let mut list: Vec<&GridAxisEntity> = index
                .children_of(parent_id)
                .iter()
                .filter_map(|e| match e {
                    Entity::GridAxis(g) => Some(g),
                    _ => None,
                })
                .collect();
            if let Some(Entity::Section(sec)) = index.get(parent_id) {
                if let Some(ref bldg_id) = sec.parent {
                    list.extend(index.children_of(bldg_id).iter().filter_map(|e| match e {
                        Entity::GridAxis(g) => Some(g),
                        _ => None,
                    }));
                }
            }
            list
        })
        .unwrap_or_default();

    let storey_wp = index
        .world_placement_of_storey(storey.id.as_str())
        .unwrap_or_default();
    let storey_z0 = storey_wp.position[2] - 0.1;
    let storey_z1 = storey_wp.position[2] + storey.height + 0.1;

    let mut mep_segments: Vec<(&MepSegmentEntity, &MepSystemEntity, Vec<Point2>)> = Vec::new();
    let mut visible_seg_ids = std::collections::BTreeSet::new();
    for seg_ent in index.entities_of_type(EntityType::MepSegment) {
        let Entity::MepSegment(seg) = seg_ent else {
            continue;
        };
        let Some(sys_id) = seg.parent.as_deref() else {
            continue;
        };
        let Some(Entity::MepSystem(sys)) = index.get(sys_id) else {
            continue;
        };
        let node_tagged = [&seg.start_node_id, &seg.end_node_id].iter().any(|nid| {
            matches!(
                index.get(nid),
                Some(Entity::MepNode(n)) if n.storey_id.as_deref() == Some(storey_id)
            )
        });
        let z_overlaps = index
            .world_aabb(&seg.id)
            .is_some_and(|b| b.max[2] >= storey_z0 && b.min[2] <= storey_z1);
        if !node_tagged && !z_overlaps {
            continue;
        }
        let Some(curve) = index.mep_segment_curve3(&seg.id) else {
            continue;
        };
        let sys_frame = index.mep_system_frame(sys_id);
        let pts_local: Vec<Point2> = curve
            .sample_polyline(0.05)
            .into_iter()
            .map(|p| {
                let wp = transform_point3(p, &sys_frame);
                world_xy_to_storey_local([wp[0], wp[1]], &storey_wp)
            })
            .collect();
        if pts_local.len() >= 2 {
            visible_seg_ids.insert(seg.id.as_str());
            mep_segments.push((seg, sys, pts_local));
        }
    }

    let mut mep_nodes: Vec<(&MepNodeEntity, &MepSystemEntity, Point2)> = Vec::new();
    for node_ent in index.entities_of_type(EntityType::MepNode) {
        let Entity::MepNode(node) = node_ent else {
            continue;
        };
        let Some(sys_id) = node.parent.as_deref() else {
            continue;
        };
        let Some(Entity::MepSystem(sys)) = index.get(sys_id) else {
            continue;
        };
        let sys_frame = index.mep_system_frame(sys_id);
        let wp = transform_point3(node.position, &sys_frame);
        let visible = node.storey_id.as_deref() == Some(storey_id)
            || (node.storey_id.is_none() && wp[2] >= storey_z0 && wp[2] <= storey_z1);
        if !visible {
            continue;
        }
        let local_xy = world_xy_to_storey_local([wp[0], wp[1]], &storey_wp);
        mep_nodes.push((node, sys, local_xy));
    }

    for fi_ent in index.entities_of_type(EntityType::FamilyInstance) {
        if let Entity::FamilyInstance(fi) = fi_ent {
            if fi.parent.as_deref() != Some(storey_id) {
                if let HostPlacement::Inline { segment_id, .. } = &fi.placement {
                    if visible_seg_ids.contains(segment_id.as_str()) {
                        family_instances.push(fi);
                    }
                }
            }
        }
    }

    let mut bounds = compute_storey_bounds(
        &index,
        storey,
        &slabs,
        &walls,
        &spaces,
        &columns,
        &stairs,
        &ramps,
        &curtain_walls,
        &shafts,
        &grid_axes,
        &family_instances,
    );
    for (_, _, pts) in &mep_segments {
        for &p in pts {
            bounds.min[0] = bounds.min[0].min(p[0]);
            bounds.min[1] = bounds.min[1].min(p[1]);
            bounds.max[0] = bounds.max[0].max(p[0]);
            bounds.max[1] = bounds.max[1].max(p[1]);
        }
    }
    for (_, _, p) in &mep_nodes {
        bounds.min[0] = bounds.min[0].min(p[0]);
        bounds.min[1] = bounds.min[1].min(p[1]);
        bounds.max[0] = bounds.max[0].max(p[0]);
        bounds.max[1] = bounds.max[1].max(p[1]);
    }
    for cov in &coverings {
        if let CoveringSurface::Horizontal { ref geometry, .. } = cov.surface {
            for p in geometry.to_polygon(0.05).outer {
                bounds.min[0] = bounds.min[0].min(p[0]);
                bounds.min[1] = bounds.min[1].min(p[1]);
                bounds.max[0] = bounds.max[0].max(p[0]);
                bounds.max[1] = bounds.max[1].max(p[1]);
            }
        }
    }
    for mass in &masses {
        match &mass.form {
            MassForm::Extruded { base, .. } => {
                for p in base.to_polygon(0.05).outer {
                    bounds.min[0] = bounds.min[0].min(p[0]);
                    bounds.min[1] = bounds.min[1].min(p[1]);
                    bounds.max[0] = bounds.max[0].max(p[0]);
                    bounds.max[1] = bounds.max[1].max(p[1]);
                }
            }
            MassForm::Lofted { base, .. } => {
                for p in &base.outer {
                    bounds.min[0] = bounds.min[0].min(p[0]);
                    bounds.min[1] = bounds.min[1].min(p[1]);
                    bounds.max[0] = bounds.max[0].max(p[0]);
                    bounds.max[1] = bounds.max[1].max(p[1]);
                }
            }
            MassForm::Freeform { .. } => {}
        }
    }
    let vp = SvgViewport::from_bounds(bounds, opts);

    let mut svg = String::with_capacity(8192);
    let _ = writeln!(
        svg,
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">"#,
        w = vp.width_px as u32,
        h = vp.height_px as u32,
    );

    let _ = writeln!(
        svg,
        r##"  <rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF"/>"##,
        w = vp.width_px as u32,
        h = vp.height_px as u32,
    );

    // 0. Site Terrain & SiteElements (Ground storey background context)
    if !terrains.is_empty() || !site_elements.is_empty() {
        let _ = writeln!(svg, r#"  <g id="site">"#);
        for terr in &terrains {
            let poly = terr.surface.boundary.to_polygon(0.05);
            let d = polygon_svg_path(&poly, &vp);
            if !d.is_empty() {
                let _ = writeln!(
                    svg,
                    r##"    <path data-entity-id="{id}" d="{d}" fill="#ECFDF5" fill-opacity="0.35" stroke="#84CC16" stroke-width="1" stroke-dasharray="6,3"/>"##,
                    id = escape_xml(&terr.id),
                );
            }
            for exc in &terr.excavations {
                let ed = polygon_svg_path(&exc.geometry.to_polygon(0.05), &vp);
                if !ed.is_empty() {
                    let _ = writeln!(
                        svg,
                        r##"    <path d="{ed}" fill="#FEF3C7" fill-opacity="0.4" stroke="#D97706" stroke-width="1" stroke-dasharray="3,2"/>"##,
                    );
                }
            }
        }
        for se in &site_elements {
            match &se.geometry {
                SiteGeometry::Area { region } => {
                    let d = polygon_svg_path(&region.to_polygon(0.05), &vp);
                    if !d.is_empty() {
                        let _ = writeln!(
                            svg,
                            r##"    <path data-entity-id="{id}" d="{d}" fill="#E2E8F0" fill-opacity="0.45" stroke="#64748B" stroke-width="1"/>"##,
                            id = escape_xml(&se.id),
                        );
                    }
                }
                SiteGeometry::Corridor { path, width } => {
                    let sw = (width * vp.scale).max(2.0);
                    for c in path {
                        let d = polyline_svg_path(&c.sample_polyline(0.05), &vp);
                        if !d.is_empty() {
                            let _ = writeln!(
                                svg,
                                r##"    <path data-entity-id="{id}" d="{d}" fill="none" stroke="#94A3B8" stroke-opacity="0.55" stroke-width="{sw:.1}" stroke-linecap="round"/>"##,
                                id = escape_xml(&se.id),
                            );
                        }
                    }
                }
            }
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 1. Grid axes (line & arc)
    if opts.show_grid && !grid_axes.is_empty() {
        let _ = writeln!(svg, r#"  <g id="grid">"#);
        for axis in &grid_axes {
            render_grid_axis(&mut svg, axis, &vp, opts.show_labels);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 2. Slabs & Footings
    if !slabs.is_empty() || !footings.is_empty() {
        let _ = writeln!(svg, r#"  <g id="slabs">"#);
        for slab in &slabs {
            let poly = slab.geometry.to_polygon(0.02);
            let d = polygon_svg_path(&poly, &vp);
            if !d.is_empty() {
                let _ = writeln!(
                    svg,
                    r##"    <path data-entity-id="{id}" d="{d}" fill="#F1F5F9" stroke="#CBD5E1" stroke-width="1" fill-rule="evenodd"/>"##,
                    id = escape_xml(&slab.id),
                );
            }
        }
        for foot in &footings {
            render_footing(&mut svg, &index, foot, &vp);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 3. Spaces
    if opts.show_spaces && !spaces.is_empty() {
        let _ = writeln!(svg, r#"  <g id="spaces">"#);
        for space in &spaces {
            render_space(&mut svg, &index, space, &vp, opts.show_labels);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 4. Shafts (outline + crossed X)
    if !shafts.is_empty() {
        let _ = writeln!(svg, r#"  <g id="shafts">"#);
        for shaft in &shafts {
            render_shaft(&mut svg, shaft, &vp, opts.show_labels);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 5. Stairs & Ramps
    if !stairs.is_empty() || !ramps.is_empty() {
        let _ = writeln!(svg, r#"  <g id="circulation">"#);
        for stair in &stairs {
            render_stair(&mut svg, stair, &vp);
        }
        for ramp in &ramps {
            render_ramp(&mut svg, ramp, &vp);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 6. Walls & Curtain Walls
    if !walls.is_empty() || !curtain_walls.is_empty() {
        let _ = writeln!(svg, r#"  <g id="walls">"#);
        for wall in &walls {
            let thickness = wall_thickness(&index, wall);
            let ring = wall.footprint_ring(thickness, 0.02);
            let pts = format_ring_points(&ring, &vp);
            if !pts.is_empty() {
                let _ = writeln!(
                    svg,
                    r##"    <polygon data-entity-id="{id}" points="{pts}" fill="#2C3038" stroke="#111827" stroke-width="0.8"/>"##,
                    id = escape_xml(&wall.id),
                );
            }
            if opts.show_labels {
                if let Some(ref mark) = wall.meta.mark {
                    let mid = wall.curve.point_at_distance(0.5 * wall.length());
                    let [sx, sy] = vp.project(mid);
                    let _ = writeln!(
                        svg,
                        r##"    <text x="{sx:.2}" y="{ty:.2}" text-anchor="middle" font-family="sans-serif" font-size="9" font-weight="600" fill="#DC2626">{label}</text>"##,
                        ty = sy - 6.0,
                        label = escape_xml(mark),
                    );
                }
            }
        }
        for cw in &curtain_walls {
            let pts_list = cw.curve.sample_polyline(0.02);
            let d = polyline_svg_path(&pts_list, &vp);
            if !d.is_empty() {
                let _ = writeln!(
                    svg,
                    r##"    <path data-entity-id="{id}" d="{d}" fill="none" stroke="#0284C7" stroke-width="3" stroke-opacity="0.7"/>"##,
                    id = escape_xml(&cw.id),
                );
            }
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 7. Columns
    if !columns.is_empty() {
        let _ = writeln!(svg, r#"  <g id="columns">"#);
        for col in &columns {
            render_column(&mut svg, &index, col, &vp, opts.show_labels);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 8. Railings
    if !railings.is_empty() {
        let _ = writeln!(svg, r#"  <g id="railings">"#);
        for rail in &railings {
            render_railing(&mut svg, rail, &vp);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 9. Openings (wall doors/windows + planar slab openings)
    let mut openings_drawn = false;
    for wall in &walls {
        let openings: Vec<&OpeningEntity> = index
            .openings_of(wall.id.as_str())
            .into_iter()
            .filter_map(|e| match e {
                Entity::Opening(o) => Some(o),
                _ => None,
            })
            .collect();
        if openings.is_empty() {
            continue;
        }
        if !openings_drawn {
            let _ = writeln!(svg, r#"  <g id="openings">"#);
            openings_drawn = true;
        }
        let thickness = wall_thickness(&index, wall);
        for opening in openings {
            render_wall_opening(&mut svg, wall, thickness, opening, &vp, opts.show_labels);
        }
    }
    for slab in &slabs {
        for op_ent in index.openings_of(slab.id.as_str()) {
            let Entity::Opening(op) = op_ent else {
                continue;
            };
            if let OpeningPlacement::Planar { ref geometry } = op.placement {
                if !openings_drawn {
                    let _ = writeln!(svg, r#"  <g id="openings">"#);
                    openings_drawn = true;
                }
                let poly = geometry.to_polygon(0.02);
                let d = polygon_svg_path(&poly, &vp);
                if !d.is_empty() {
                    let _ = writeln!(
                        svg,
                        r##"    <path data-entity-id="{id}" d="{d}" fill="#FFFFFF" stroke="#64748B" stroke-width="1" stroke-dasharray="4,3"/>"##,
                        id = escape_xml(&op.id),
                    );
                }
            }
        }
    }
    if openings_drawn {
        let _ = writeln!(svg, "  </g>");
    }

    // 9a. MEP Single-Line Graph (pipes, ducts, trays, cables, nodes)
    if !mep_segments.is_empty() || !mep_nodes.is_empty() {
        let _ = writeln!(svg, r#"  <g id="mep">"#);
        for (seg, sys, pts) in &mep_segments {
            let d = polyline_svg_path(pts, &vp);
            if d.is_empty() {
                continue;
            }
            let dash = if matches!(seg.kind, MepSegmentKind::Cable | MepSegmentKind::Wire)
                || seg.hosted_in_carrier_id.is_some()
            {
                r#" stroke-dasharray="4,3""#
            } else {
                ""
            };
            let _ = writeln!(
                svg,
                r#"    <path data-entity-id="{id}" d="{d}" fill="none" stroke="{color}" stroke-width="2.5" stroke-linecap="round"{dash}/>"#,
                id = escape_xml(&seg.id),
                color = escape_xml(&sys.color),
            );
        }
        for (node, sys, pt) in &mep_nodes {
            let [sx, sy] = vp.project(*pt);
            let r = match node.kind {
                MepNodeKind::Port
                | MepNodeKind::Tee
                | MepNodeKind::Cross
                | MepNodeKind::RiserAnchor => 4.0,
                _ => 3.0,
            };
            let _ = writeln!(
                svg,
                r##"    <circle data-entity-id="{id}" cx="{sx:.2}" cy="{sy:.2}" r="{r:.1}" fill="{color}" stroke="#FFFFFF" stroke-width="1"/>"##,
                id = escape_xml(&node.id),
                color = escape_xml(&sys.color),
            );
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 9b. FamilyInstances (furniture, MEP terminals/equipment, wall/surface hosted)
    if !family_instances.is_empty() {
        let _ = writeln!(svg, r#"  <g id="family-instances">"#);
        let storey_wp = index
            .world_placement_of_storey(storey.id.as_str())
            .unwrap_or_default();
        for fi in &family_instances {
            render_family_instance(&mut svg, &index, fi, &storey_wp, &vp, opts.show_labels);
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 9c. Coverings & Storey Masses
    if !coverings.is_empty() {
        let _ = writeln!(svg, r#"  <g id="coverings">"#);
        for cov in &coverings {
            match &cov.surface {
                CoveringSurface::Horizontal { geometry, .. } => {
                    let d = polygon_svg_path(&geometry.to_polygon(0.05), &vp);
                    if !d.is_empty() {
                        let _ = writeln!(
                            svg,
                            r##"    <path data-entity-id="{id}" d="{d}" fill="#F8FAFC" fill-opacity="0.5" stroke="#64748B" stroke-width="0.8"/>"##,
                            id = escape_xml(&cov.id),
                        );
                    }
                }
                CoveringSurface::WallFace {
                    wall_id,
                    u_start,
                    u_end,
                    ..
                } => {
                    if let Some(Entity::Wall(wall)) = index.get(wall_id) {
                        let p0 = wall.curve.point_at_distance(*u_start);
                        let p1 = wall.curve.point_at_distance(*u_end);
                        let d = polyline_svg_path(&[p0, p1], &vp);
                        if !d.is_empty() {
                            let _ = writeln!(
                                svg,
                                r##"    <path data-entity-id="{id}" d="{d}" fill="none" stroke="#F59E0B" stroke-width="2"/>"##,
                                id = escape_xml(&cov.id),
                            );
                        }
                    }
                }
            }
        }
        let _ = writeln!(svg, "  </g>");
    }

    if !masses.is_empty() {
        let _ = writeln!(svg, r#"  <g id="masses">"#);
        for mass in &masses {
            let poly = match &mass.form {
                MassForm::Extruded { base, .. } => Some(base.to_polygon(0.05)),
                MassForm::Lofted { base, .. } => Some(base.clone()),
                MassForm::Freeform { .. } => None,
            };
            if let Some(p) = poly {
                let d = polygon_svg_path(&p, &vp);
                if !d.is_empty() {
                    let _ = writeln!(
                        svg,
                        r##"    <path data-entity-id="{id}" d="{d}" fill="#6366F1" fill-opacity="0.15" stroke="#4F46E5" stroke-width="1.2" stroke-dasharray="5,3"/>"##,
                        id = escape_xml(&mass.id),
                    );
                }
            }
        }
        let _ = writeln!(svg, "  </g>");
    }

    // 10. Title bar & scale bar
    render_title_bar(&mut svg, storey, model.revision, vp.width_px);
    render_scale_bar(&mut svg, &vp);

    svg.push_str("</svg>");
    Ok(svg)
}

fn wall_thickness(index: &ModelIndex<'_>, wall: &WallEntity) -> f64 {
    match index.get(&wall.type_id) {
        Some(Entity::AssemblyType(at)) => at.total_thickness().max(0.05),
        _ => 0.2,
    }
}

fn expand_aabb2(acc: &mut Option<Aabb2>, p: Point2) {
    if !p[0].is_finite() || !p[1].is_finite() {
        return;
    }
    match acc {
        Some(cur) => cur.expand_point(p),
        None => *acc = Some(Aabb2::from_point(p)),
    }
}

#[allow(clippy::too_many_arguments)]
fn compute_storey_bounds(
    index: &ModelIndex<'_>,
    storey: &StoreyEntity,
    slabs: &[&SlabEntity],
    walls: &[&WallEntity],
    spaces: &[&SpaceEntity],
    columns: &[&ColumnEntity],
    stairs: &[&StairEntity],
    ramps: &[&RampEntity],
    curtain_walls: &[&CurtainWallEntity],
    shafts: &[&ShaftEntity],
    grid_axes: &[&GridAxisEntity],
    family_instances: &[&FamilyInstanceEntity],
) -> Aabb2 {
    let mut acc: Option<Aabb2> = None;

    for slab in slabs {
        for p in slab.geometry.to_polygon(0.05).outer {
            expand_aabb2(&mut acc, p);
        }
    }
    for wall in walls {
        let t = wall_thickness(index, wall);
        for p in wall.footprint_ring(t, 0.05) {
            expand_aabb2(&mut acc, p);
        }
    }
    for space in spaces {
        for p in space.geometry.to_polygon(0.05).outer {
            expand_aabb2(&mut acc, p);
        }
    }
    for col in columns {
        expand_aabb2(&mut acc, [col.base[0] - 0.5, col.base[1] - 0.5]);
        expand_aabb2(&mut acc, [col.base[0] + 0.5, col.base[1] + 0.5]);
    }
    for stair in stairs {
        for part in &stair.parts {
            match part {
                StairPart::Flight { path, .. } => {
                    for p in path.sample_polyline(0.05) {
                        expand_aabb2(&mut acc, p);
                    }
                }
                StairPart::Landing { geometry, .. } => {
                    for p in geometry.to_polygon(0.05).outer {
                        expand_aabb2(&mut acc, p);
                    }
                }
            }
        }
    }
    for ramp in ramps {
        for part in &ramp.parts {
            match part {
                RampPart::Run { path, .. } => {
                    for p in path.sample_polyline(0.05) {
                        expand_aabb2(&mut acc, p);
                    }
                }
                RampPart::Landing { geometry, .. } => {
                    for p in geometry.to_polygon(0.05).outer {
                        expand_aabb2(&mut acc, p);
                    }
                }
            }
        }
    }
    for cw in curtain_walls {
        for p in cw.curve.sample_polyline(0.05) {
            expand_aabb2(&mut acc, p);
        }
    }
    for shaft in shafts {
        for p in shaft.geometry.to_polygon(0.05).outer {
            expand_aabb2(&mut acc, p);
        }
    }
    let storey_wp = index
        .world_placement_of_storey(storey.id.as_str())
        .unwrap_or_default();
    for fi in family_instances {
        if let Some(pts) = family_instance_storey_footprint(index, fi, &storey_wp) {
            for p in pts {
                expand_aabb2(&mut acc, p);
            }
        }
    }
    for axis in grid_axes {
        for p in axis.curve.sample_polyline(0.05) {
            expand_aabb2(&mut acc, p);
        }
    }

    acc.unwrap_or(Aabb2 {
        min: [-5.0, -5.0],
        max: [5.0, 5.0],
    })
}

fn polygon_svg_path(poly: &Polygon2, vp: &SvgViewport) -> String {
    let mut d = String::new();
    append_ring_path(&mut d, &poly.outer, vp);
    for hole in &poly.holes {
        append_ring_path(&mut d, hole, vp);
    }
    d
}

fn append_ring_path(d: &mut String, ring: &[Point2], vp: &SvgViewport) {
    if ring.len() < 3 {
        return;
    }
    for (i, &p) in ring.iter().enumerate() {
        let [sx, sy] = vp.project(p);
        if i == 0 {
            if !d.is_empty() {
                d.push(' ');
            }
            let _ = write!(d, "M {sx:.2} {sy:.2}");
        } else {
            let _ = write!(d, " L {sx:.2} {sy:.2}");
        }
    }
    d.push_str(" Z");
}

fn polyline_svg_path(pts: &[Point2], vp: &SvgViewport) -> String {
    if pts.len() < 2 {
        return String::new();
    }
    let mut d = String::new();
    for (i, &p) in pts.iter().enumerate() {
        let [sx, sy] = vp.project(p);
        if i == 0 {
            let _ = write!(d, "M {sx:.2} {sy:.2}");
        } else {
            let _ = write!(d, " L {sx:.2} {sy:.2}");
        }
    }
    d
}

fn format_ring_points(ring: &[Point2], vp: &SvgViewport) -> String {
    let mut out = String::new();
    for (i, &p) in ring.iter().enumerate() {
        let [sx, sy] = vp.project(p);
        if i > 0 {
            out.push(' ');
        }
        let _ = write!(out, "{sx:.2},{sy:.2}");
    }
    out
}

fn world_xy_to_storey_local(world: Point2, storey_wp: &Placement2) -> Point2 {
    let dx = world[0] - storey_wp.position[0];
    let dy = world[1] - storey_wp.position[1];
    let (sin_r, cos_r) = storey_wp.rotation_z.sin_cos();
    [dx * cos_r + dy * sin_r, -dx * sin_r + dy * cos_r]
}

fn family_instance_storey_footprint(
    index: &ModelIndex<'_>,
    fi: &FamilyInstanceEntity,
    storey_wp: &Placement2,
) -> Option<[Point2; 4]> {
    let Entity::FamilyType(ft) = index.get(&fi.type_id)? else {
        return None;
    };
    let local_box = ft.shape.local_aabb()?;
    let world_p = index.world_placement_of_family_instance(&fi.id)?;
    let z_mid = 0.5 * (local_box.min[2] + local_box.max[2]);
    let corners = [
        [local_box.min[0], local_box.min[1], z_mid],
        [local_box.max[0], local_box.min[1], z_mid],
        [local_box.max[0], local_box.max[1], z_mid],
        [local_box.min[0], local_box.max[1], z_mid],
    ];
    let mut out = [[0.0, 0.0]; 4];
    for (i, c) in corners.iter().enumerate() {
        let wp = transform_point3_by_placement3(*c, &world_p, fi.scale, fi.mirrored);
        out[i] = world_xy_to_storey_local([wp[0], wp[1]], storey_wp);
    }
    Some(out)
}

fn render_family_instance(
    svg: &mut String,
    index: &ModelIndex<'_>,
    fi: &FamilyInstanceEntity,
    storey_wp: &Placement2,
    vp: &SvgViewport,
    show_labels: bool,
) {
    let Some(ring) = family_instance_storey_footprint(index, fi, storey_wp) else {
        return;
    };
    let pts = format_ring_points(&ring, vp);
    if pts.is_empty() {
        return;
    }
    let _ = writeln!(
        svg,
        r##"    <polygon data-entity-id="{id}" points="{pts}" fill="#E0F2FE" fill-opacity="0.7" stroke="#0284C7" stroke-width="1"/>"##,
        id = escape_xml(&fi.id),
    );
    if show_labels {
        if let Some(ref mark) = fi.meta.mark {
            let cx = 0.25 * (ring[0][0] + ring[1][0] + ring[2][0] + ring[3][0]);
            let cy = 0.25 * (ring[0][1] + ring[1][1] + ring[2][1] + ring[3][1]);
            let [sx, sy] = vp.project([cx, cy]);
            let _ = writeln!(
                svg,
                r##"    <text x="{sx:.2}" y="{ty:.2}" text-anchor="middle" font-family="sans-serif" font-size="8" fill="#0369A1">{label}</text>"##,
                ty = sy + 3.0,
                label = escape_xml(mark),
            );
        }
    }
}

fn render_grid_axis(svg: &mut String, axis: &GridAxisEntity, vp: &SvgViewport, show_labels: bool) {
    let pts = axis.curve.sample_polyline(0.02);
    let d = polyline_svg_path(&pts, vp);
    if !d.is_empty() {
        let _ = writeln!(
            svg,
            r##"    <path data-entity-id="{id}" d="{d}" fill="none" stroke="#94A3B8" stroke-width="1" stroke-dasharray="6,4"/>"##,
            id = escape_xml(&axis.id),
        );
    }

    if show_labels && pts.len() >= 2 {
        let p0 = vp.project(pts[0]);
        let p1 = vp.project(pts[1]);
        let dx = p0[0] - p1[0];
        let dy = p0[1] - p1[1];
        let len = dx.hypot(dy);
        let (bx, by) = if len > EPS {
            (p0[0] + (dx / len) * 14.0, p0[1] + (dy / len) * 14.0)
        } else {
            (p0[0], p0[1])
        };
        let _ = writeln!(
            svg,
            r##"    <circle cx="{bx:.2}" cy="{by:.2}" r="11" fill="#FFFFFF" stroke="#64748B" stroke-width="1.2"/>"##,
        );
        let _ = writeln!(
            svg,
            r##"    <text x="{bx:.2}" y="{ty:.2}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#334155">{label}</text>"##,
            ty = by + 4.0,
            label = escape_xml(&axis.name),
        );
    }
}

fn polygon_label_anchor(ring: &[Point2]) -> Point2 {
    if ring.len() < 3 {
        return ring.first().copied().unwrap_or([0.0, 0.0]);
    }
    let mut area2 = 0.0;
    let mut cx = 0.0;
    let mut cy = 0.0;
    let n = ring.len();
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        let cross = a[0] * b[1] - b[0] * a[1];
        area2 += cross;
        cx += (a[0] + b[0]) * cross;
        cy += (a[1] + b[1]) * cross;
    }
    if area2.abs() > EPS {
        [cx / (3.0 * area2), cy / (3.0 * area2)]
    } else if let Some(b) = Aabb2::from_points(ring.iter().copied()) {
        [0.5 * (b.min[0] + b.max[0]), 0.5 * (b.min[1] + b.max[1])]
    } else {
        [0.0, 0.0]
    }
}

fn render_space(
    svg: &mut String,
    index: &ModelIndex<'_>,
    space: &SpaceEntity,
    vp: &SvgViewport,
    show_labels: bool,
) {
    let poly = space.geometry.to_polygon(0.02);
    let d = polygon_svg_path(&poly, vp);
    if d.is_empty() {
        return;
    }
    let fill = index
        .zones_of_space(&space.id)
        .first()
        .and_then(|z| match z {
            Entity::Zone(zone) => zone.color.as_deref(),
            _ => None,
        })
        .unwrap_or_else(|| space_function_color(space.function));

    let _ = writeln!(
        svg,
        r##"    <path data-entity-id="{id}" d="{d}" fill="{fill}" fill-opacity="0.45" stroke="#94A3B8" stroke-width="0.75" fill-rule="evenodd"/>"##,
        id = escape_xml(&space.id),
    );

    if show_labels {
        let anchor = polygon_label_anchor(&poly.outer);
        let [sx, sy] = vp.project(anchor);
        let area = polygon_area(&poly);
        let title = match (&space.number, &space.meta.mark) {
            (Some(num), _) => format!("{num} {}", space.name),
            (None, Some(m)) => format!("{m} {}", space.name),
            (None, None) => space.name.clone(),
        };
        let _ = writeln!(
            svg,
            r##"    <text x="{sx:.2}" y="{y1:.2}" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="600" fill="#1E293B">{name}</text>"##,
            y1 = sy - 2.0,
            name = escape_xml(&title),
        );
        let _ = writeln!(
            svg,
            r##"    <text x="{sx:.2}" y="{y2:.2}" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#475569">{area:.1} m²</text>"##,
            y2 = sy + 11.0,
        );
    }
}

fn render_shaft(svg: &mut String, shaft: &ShaftEntity, vp: &SvgViewport, show_labels: bool) {
    let poly = shaft.geometry.to_polygon(0.02);
    let d = polygon_svg_path(&poly, vp);
    if d.is_empty() {
        return;
    }
    let _ = writeln!(
        svg,
        r##"    <path data-entity-id="{id}" d="{d}" fill="#FFFFFF" stroke="#475569" stroke-width="1.2" fill-rule="evenodd"/>"##,
        id = escape_xml(&shaft.id),
    );
    if let Some(b) = Aabb2::from_points(poly.outer.iter().copied()) {
        let p00 = vp.project([b.min[0], b.min[1]]);
        let p11 = vp.project([b.max[0], b.max[1]]);
        let p10 = vp.project([b.max[0], b.min[1]]);
        let p01 = vp.project([b.min[0], b.max[1]]);
        let _ = writeln!(
            svg,
            r##"    <line x1="{:.2}" y1="{:.2}" x2="{:.2}" y2="{:.2}" stroke="#64748B" stroke-width="0.9"/>"##,
            p00[0], p00[1], p11[0], p11[1],
        );
        let _ = writeln!(
            svg,
            r##"    <line x1="{:.2}" y1="{:.2}" x2="{:.2}" y2="{:.2}" stroke="#64748B" stroke-width="0.9"/>"##,
            p10[0], p10[1], p01[0], p01[1],
        );
        if show_labels {
            if let Some(ref mark) = shaft.meta.mark {
                let c = vp.project([0.5 * (b.min[0] + b.max[0]), 0.5 * (b.min[1] + b.max[1])]);
                let _ = writeln!(
                    svg,
                    r##"    <text x="{:.2}" y="{:.2}" text-anchor="middle" font-family="sans-serif" font-size="9" fill="#475569">{}</text>"##,
                    c[0],
                    c[1] + 3.0,
                    escape_xml(mark),
                );
            }
        }
    }
}

fn render_column(
    svg: &mut String,
    index: &ModelIndex<'_>,
    col: &ColumnEntity,
    vp: &SvgViewport,
    show_labels: bool,
) {
    let Some(Entity::ProfileType(pt)) = index.get(&col.type_id) else {
        return;
    };
    let poly = pt.profile.to_polygon(12);
    let (sin_r, cos_r) = col.rotation_z.sin_cos();
    let xform = |p: Point2| -> Point2 {
        [
            col.base[0] + p[0] * cos_r - p[1] * sin_r,
            col.base[1] + p[0] * sin_r + p[1] * cos_r,
        ]
    };
    let world_poly = Polygon2 {
        outer: poly.outer.into_iter().map(xform).collect(),
        holes: poly
            .holes
            .into_iter()
            .map(|h| h.into_iter().map(xform).collect())
            .collect(),
    };
    let d = polygon_svg_path(&world_poly, vp);
    if !d.is_empty() {
        let _ = writeln!(
            svg,
            r##"    <path data-entity-id="{id}" d="{d}" fill="#1E293B" stroke="#0F172A" stroke-width="1" fill-rule="evenodd"/>"##,
            id = escape_xml(&col.id),
        );
    }
    if show_labels {
        if let Some(ref mark) = col.meta.mark {
            let [sx, sy] = vp.project(col.base);
            let _ = writeln!(
                svg,
                r##"    <text x="{sx:.2}" y="{ty:.2}" text-anchor="start" font-family="sans-serif" font-size="9" font-weight="600" fill="#0F172A">{label}</text>"##,
                sx = sx + 6.0,
                ty = sy - 6.0,
                label = escape_xml(mark),
            );
        }
    }
}

fn render_footing(
    svg: &mut String,
    index: &ModelIndex<'_>,
    foot: &FootingEntity,
    vp: &SvgViewport,
) {
    let poly = match &foot.geometry {
        FootingGeometry::Point { at, rotation_z, .. } => {
            let Some(Entity::ProfileType(pt)) = index.get(&foot.type_id) else {
                return;
            };
            let base = pt.profile.to_polygon(12);
            let (sin_r, cos_r) = rotation_z.sin_cos();
            let xform = |p: Point2| -> Point2 {
                [
                    at[0] + p[0] * cos_r - p[1] * sin_r,
                    at[1] + p[0] * sin_r + p[1] * cos_r,
                ]
            };
            Polygon2 {
                outer: base.outer.into_iter().map(xform).collect(),
                holes: Vec::new(),
            }
        }
        FootingGeometry::Strip { curve, .. } => {
            let w = match index.get(&foot.type_id) {
                Some(Entity::ProfileType(pt)) => pt
                    .profile
                    .aabb2()
                    .map(|b| (b.max[0] - b.min[0]).max(b.max[1] - b.min[1]))
                    .unwrap_or(0.6),
                _ => 0.6,
            };
            let hw = 0.5 * w;
            let pts = curve.sample_polyline(0.05);
            let len = curve.length().max(EPS);
            let mut r = Vec::new();
            let mut l = Vec::new();
            for (i, &p) in pts.iter().enumerate() {
                let s = len * (i as f64) / ((pts.len() - 1).max(1) as f64);
                let u = curve.tangent_at_distance(s);
                let n = [-u[1], u[0]];
                r.push([p[0] - n[0] * hw, p[1] - n[1] * hw]);
                l.push([p[0] + n[0] * hw, p[1] + n[1] * hw]);
            }
            l.reverse();
            r.extend(l);
            Polygon2 {
                outer: r,
                holes: Vec::new(),
            }
        }
        FootingGeometry::Polygon { region } => region.to_polygon(0.02),
    };
    let d = polygon_svg_path(&poly, vp);
    if !d.is_empty() {
        let _ = writeln!(
            svg,
            r##"    <path data-entity-id="{id}" d="{d}" fill="none" stroke="#78716C" stroke-width="1" stroke-dasharray="4,2"/>"##,
            id = escape_xml(&foot.id),
        );
    }
}

fn render_stair(svg: &mut String, stair: &StairEntity, vp: &SvgViewport) {
    for part in &stair.parts {
        match part {
            StairPart::Flight {
                path,
                width,
                riser_count,
                ..
            } => {
                let len = path.length();
                let hw = 0.5 * *width;
                let n = (*riser_count).max(1) as usize;
                if len <= EPS {
                    continue;
                }
                // Flight outline
                let steps = 8usize;
                let mut right = Vec::with_capacity(steps + 1);
                let mut left = Vec::with_capacity(steps + 1);
                for k in 0..=steps {
                    let s = len * (k as f64) / (steps as f64);
                    let p = path.point_at_distance(s);
                    let u = path.tangent_at_distance(s);
                    let nn = [-u[1], u[0]];
                    right.push([p[0] - nn[0] * hw, p[1] - nn[1] * hw]);
                    left.push([p[0] + nn[0] * hw, p[1] + nn[1] * hw]);
                }
                left.reverse();
                right.extend(left);
                let d = polygon_svg_path(
                    &Polygon2 {
                        outer: right,
                        holes: Vec::new(),
                    },
                    vp,
                );
                let _ = writeln!(
                    svg,
                    r##"    <path data-entity-id="{id}" d="{d}" fill="#F8FAFC" stroke="#475569" stroke-width="1"/>"##,
                    id = escape_xml(&stair.id),
                );
                // Treads
                for i in 1..n {
                    let s = len * (i as f64) / (n as f64);
                    let p = path.point_at_distance(s);
                    let u = path.tangent_at_distance(s);
                    let nn = [-u[1], u[0]];
                    let a = vp.project([p[0] - nn[0] * hw, p[1] - nn[1] * hw]);
                    let b = vp.project([p[0] + nn[0] * hw, p[1] + nn[1] * hw]);
                    let _ = writeln!(
                        svg,
                        r##"    <line x1="{:.2}" y1="{:.2}" x2="{:.2}" y2="{:.2}" stroke="#94A3B8" stroke-width="0.8"/>"##,
                        a[0], a[1], b[0], b[1],
                    );
                }
                // Walk line + UP arrowhead + cut line
                let walk_pts = path.sample_polyline(0.02);
                let walk_d = polyline_svg_path(&walk_pts, vp);
                let _ = writeln!(
                    svg,
                    r##"    <path d="{walk_d}" fill="none" stroke="#334155" stroke-width="1"/>"##,
                );
                let end_p = path.point_at_distance(len);
                let end_u = path.tangent_at_distance(len);
                let end_n = [-end_u[1], end_u[0]];
                let tip = vp.project(end_p);
                let wing1 = vp.project([
                    end_p[0] - end_u[0] * 0.25 + end_n[0] * 0.14,
                    end_p[1] - end_u[1] * 0.25 + end_n[1] * 0.14,
                ]);
                let wing2 = vp.project([
                    end_p[0] - end_u[0] * 0.25 - end_n[0] * 0.14,
                    end_p[1] - end_u[1] * 0.25 - end_n[1] * 0.14,
                ]);
                let _ = writeln!(
                    svg,
                    r##"    <polyline points="{:.2},{:.2} {:.2},{:.2} {:.2},{:.2}" fill="none" stroke="#334155" stroke-width="1.2"/>"##,
                    wing1[0], wing1[1], tip[0], tip[1], wing2[0], wing2[1],
                );
                // Diagonal cut line at mid-flight
                let mid_p = path.point_at_distance(0.5 * len);
                let mid_u = path.tangent_at_distance(0.5 * len);
                let mid_n = [-mid_u[1], mid_u[0]];
                let c0 = vp.project([
                    mid_p[0] - mid_n[0] * (hw + 0.08) - mid_u[0] * 0.12,
                    mid_p[1] - mid_n[1] * (hw + 0.08) - mid_u[1] * 0.12,
                ]);
                let c1 = vp.project([
                    mid_p[0] + mid_n[0] * (hw + 0.08) + mid_u[0] * 0.12,
                    mid_p[1] + mid_n[1] * (hw + 0.08) + mid_u[1] * 0.12,
                ]);
                let _ = writeln!(
                    svg,
                    r##"    <line x1="{:.2}" y1="{:.2}" x2="{:.2}" y2="{:.2}" stroke="#475569" stroke-width="1" stroke-dasharray="3,2"/>"##,
                    c0[0], c0[1], c1[0], c1[1],
                );
            }
            StairPart::Landing { geometry, .. } => {
                let poly = geometry.to_polygon(0.02);
                let d = polygon_svg_path(&poly, vp);
                if !d.is_empty() {
                    let _ = writeln!(
                        svg,
                        r##"    <path data-entity-id="{id}" d="{d}" fill="#F8FAFC" stroke="#475569" stroke-width="1"/>"##,
                        id = escape_xml(&stair.id),
                    );
                }
            }
        }
    }
}

fn render_ramp(svg: &mut String, ramp: &RampEntity, vp: &SvgViewport) {
    for part in &ramp.parts {
        match part {
            RampPart::Run { path, width, .. } => {
                let len = path.length();
                let hw = 0.5 * *width;
                if len <= EPS {
                    continue;
                }
                let p0 = path.point_at_distance(0.0);
                let p1 = path.point_at_distance(len);
                let u = path.tangent_at_distance(0.0);
                let nn = [-u[1], u[0]];
                let quad = [
                    [p0[0] - nn[0] * hw, p0[1] - nn[1] * hw],
                    [p1[0] - nn[0] * hw, p1[1] - nn[1] * hw],
                    [p1[0] + nn[0] * hw, p1[1] + nn[1] * hw],
                    [p0[0] + nn[0] * hw, p0[1] + nn[1] * hw],
                ];
                let d = polygon_svg_path(
                    &Polygon2 {
                        outer: quad.to_vec(),
                        holes: Vec::new(),
                    },
                    vp,
                );
                let _ = writeln!(
                    svg,
                    r##"    <path data-entity-id="{id}" d="{d}" fill="#F8FAFC" stroke="#64748B" stroke-width="1"/>"##,
                    id = escape_xml(&ramp.id),
                );
            }
            RampPart::Landing { geometry, .. } => {
                let poly = geometry.to_polygon(0.02);
                let d = polygon_svg_path(&poly, vp);
                if !d.is_empty() {
                    let _ = writeln!(
                        svg,
                        r##"    <path data-entity-id="{id}" d="{d}" fill="#F8FAFC" stroke="#64748B" stroke-width="1"/>"##,
                        id = escape_xml(&ramp.id),
                    );
                }
            }
        }
    }
}

fn render_railing(svg: &mut String, rail: &RailingEntity, vp: &SvgViewport) {
    if let RailingSource::Path { curves } = &rail.source {
        let mut pts = Vec::new();
        for c in curves {
            for p in c.sample_polyline(0.02) {
                pts.push([p[0], p[1]]);
            }
        }
        let d = polyline_svg_path(&pts, vp);
        if !d.is_empty() {
            let _ = writeln!(
                svg,
                r##"    <path data-entity-id="{id}" d="{d}" fill="none" stroke="#475569" stroke-width="1.4"/>"##,
                id = escape_xml(&rail.id),
            );
        }
    }
    let _ = WallSide::Center;
}

fn render_wall_opening(
    svg: &mut String,
    wall: &WallEntity,
    thickness: f64,
    opening: &OpeningEntity,
    vp: &SvgViewport,
    show_labels: bool,
) {
    let OpeningPlacement::Wall {
        offset_along_axis,
        width,
        ..
    } = opening.placement
    else {
        return;
    };

    let len = wall.length();
    if len <= EPS {
        return;
    }
    let (y_min, y_max) = wall.cross_axis_span(thickness);
    let y_mid = 0.5 * (y_min + y_max);

    let x0 = offset_along_axis.clamp(0.0, len);
    let x1 = (offset_along_axis + width).clamp(0.0, len);
    if x1 - x0 <= EPS {
        return;
    }

    let pt = |s: f64, y: f64| -> Point2 {
        let p = wall.curve.point_at_distance(s);
        let u = wall.curve.tangent_at_distance(s);
        let n = [-u[1], u[0]];
        [p[0] + n[0] * y, p[1] + n[1] * y]
    };

    // White gap polygon following wall curve
    let steps = 4usize;
    let mut gap_ring = Vec::with_capacity((steps + 1) * 2);
    let mut left_ring = Vec::with_capacity(steps + 1);
    for k in 0..=steps {
        let s = x0 + (x1 - x0) * (k as f64) / (steps as f64);
        gap_ring.push(pt(s, y_min));
        left_ring.push(pt(s, y_max));
    }
    left_ring.reverse();
    gap_ring.extend(left_ring);
    let gap_pts = format_ring_points(&gap_ring, vp);
    let _ = writeln!(
        svg,
        r##"    <polygon data-entity-id="{id}" points="{gap_pts}" fill="#FFFFFF" stroke="none"/>"##,
        id = escape_xml(&opening.id),
    );

    match opening.kind {
        OpeningKind::Window | OpeningKind::Skylight => {
            let half = (thickness * 0.2).max(0.02);
            let a0 = vp.project(pt(x0, y_mid - half));
            let a1 = vp.project(pt(x1, y_mid - half));
            let b0 = vp.project(pt(x0, y_mid + half));
            let b1 = vp.project(pt(x1, y_mid + half));
            let _ = writeln!(
                svg,
                r##"    <line x1="{:.2}" y1="{:.2}" x2="{:.2}" y2="{:.2}" stroke="#0284C7" stroke-width="1.5"/>"##,
                a0[0], a0[1], a1[0], a1[1],
            );
            let _ = writeln!(
                svg,
                r##"    <line x1="{:.2}" y1="{:.2}" x2="{:.2}" y2="{:.2}" stroke="#0284C7" stroke-width="1.5"/>"##,
                b0[0], b0[1], b1[0], b1[1],
            );
        }
        OpeningKind::Door | OpeningKind::Gate => {
            let s_hinge = if opening.flip_hand { x1 } else { x0 };
            let s_latch = if opening.flip_hand { x0 } else { x1 };
            let y_face = if opening.flip_facing { y_min } else { y_max };
            let swing_dir = if opening.flip_facing { -1.0 } else { 1.0 };

            let hinge = pt(s_hinge, y_face);
            let latch = pt(s_latch, y_face);
            let open_w = dist2(hinge, latch).max(EPS);
            let u_h = wall.curve.tangent_at_distance(s_hinge);
            let n_h = [-u_h[1], u_h[0]];
            let leaf_tip = [
                hinge[0] + n_h[0] * swing_dir * open_w,
                hinge[1] + n_h[1] * swing_dir * open_w,
            ];

            let h_px = vp.project(hinge);
            let l_px = vp.project(latch);
            let t_px = vp.project(leaf_tip);
            let r_px = open_w * vp.scale;

            let vt = [t_px[0] - h_px[0], t_px[1] - h_px[1]];
            let vl = [l_px[0] - h_px[0], l_px[1] - h_px[1]];
            let cross = vt[0] * vl[1] - vt[1] * vl[0];
            let sweep_flag = if cross >= 0.0 { 1 } else { 0 };

            let _ = writeln!(
                svg,
                r##"    <line x1="{:.2}" y1="{:.2}" x2="{:.2}" y2="{:.2}" stroke="#D97706" stroke-width="1.6"/>"##,
                h_px[0], h_px[1], t_px[0], t_px[1],
            );
            let _ = writeln!(
                svg,
                r##"    <path d="M {tx:.2} {ty:.2} A {r:.2} {r:.2} 0 0 {sweep} {lx:.2} {ly:.2}" fill="none" stroke="#D97706" stroke-width="1" stroke-dasharray="3,2"/>"##,
                tx = t_px[0],
                ty = t_px[1],
                r = r_px,
                sweep = sweep_flag,
                lx = l_px[0],
                ly = l_px[1],
            );
        }
        OpeningKind::Void => {
            let _ = writeln!(
                svg,
                r##"    <polygon points="{gap_pts}" fill="none" stroke="#64748B" stroke-width="1" stroke-dasharray="4,3"/>"##,
            );
        }
    }

    if show_labels {
        if let Some(ref mark) = opening.meta.mark {
            let [sx, sy] = vp.project(pt(0.5 * (x0 + x1), y_mid));
            let _ = writeln!(
                svg,
                r##"    <text x="{sx:.2}" y="{ty:.2}" text-anchor="middle" font-family="sans-serif" font-size="8" fill="#B45309">{label}</text>"##,
                ty = sy + 3.0,
                label = escape_xml(mark),
            );
        }
    }
}

fn render_title_bar(svg: &mut String, storey: &StoreyEntity, revision: u64, width_px: f64) {
    let _ = writeln!(svg, r#"  <g id="title-bar">"#);
    let _ = writeln!(
        svg,
        r##"    <rect x="0" y="0" width="{w:.0}" height="36" fill="#F8FAFC" stroke="#E2E8F0" stroke-width="1"/>"##,
        w = width_px,
    );
    let _ = writeln!(
        svg,
        r##"    <text x="16" y="23" font-family="sans-serif" font-size="14" font-weight="600" fill="#0F172A">{name}</text>"##,
        name = escape_xml(&storey.name),
    );
    let _ = writeln!(
        svg,
        r##"    <text x="{rx:.0}" y="23" text-anchor="end" font-family="sans-serif" font-size="12" fill="#475569">EL {elev:+.2} m  |  rev {rev}</text>"##,
        rx = (width_px - 16.0).max(16.0),
        elev = storey.elevation,
        rev = revision,
    );
    let _ = writeln!(svg, "  </g>");
}

fn render_scale_bar(svg: &mut String, vp: &SvgViewport) {
    const CANDIDATES: [f64; 10] = [0.2, 0.5, 1.0, 2.0, 5.0, 10.0, 20.0, 50.0, 100.0, 200.0];
    let target_px = 120.0;
    let mut best_m = 1.0;
    let mut best_diff = f64::INFINITY;
    for &m in &CANDIDATES {
        let px = m * vp.scale;
        let diff = (px - target_px).abs();
        if diff < best_diff && px >= 20.0 && px <= vp.width_px * 0.4 {
            best_diff = diff;
            best_m = m;
        }
    }
    let bar_px = (best_m * vp.scale).clamp(20.0, (vp.width_px * 0.4).max(20.0));
    let x0 = 20.0;
    let x1 = x0 + bar_px;
    let y = (vp.height_px - 18.0).max(46.0);
    let label = if best_m < 1.0 {
        format!("{best_m:.1} m")
    } else {
        format!("{best_m:.0} m")
    };

    let _ = writeln!(svg, r#"  <g id="scale-bar">"#);
    let _ = writeln!(
        svg,
        r##"    <line x1="{x0:.1}" y1="{y:.1}" x2="{x1:.1}" y2="{y:.1}" stroke="#0F172A" stroke-width="2"/>"##,
    );
    let _ = writeln!(
        svg,
        r##"    <line x1="{x0:.1}" y1="{y0:.1}" x2="{x0:.1}" y2="{y1:.1}" stroke="#0F172A" stroke-width="2"/>"##,
        y0 = y - 5.0,
        y1 = y + 5.0,
    );
    let _ = writeln!(
        svg,
        r##"    <line x1="{x1:.1}" y1="{y0:.1}" x2="{x1:.1}" y2="{y1:.1}" stroke="#0F172A" stroke-width="2"/>"##,
        y0 = y - 5.0,
        y1 = y + 5.0,
    );
    let _ = writeln!(
        svg,
        r##"    <text x="{xm:.1}" y="{yt:.1}" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0F172A">{label}</text>"##,
        xm = 0.5 * (x0 + x1),
        yt = y - 7.0,
    );
    let _ = writeln!(svg, "  </g>");
}

pub(crate) fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}
