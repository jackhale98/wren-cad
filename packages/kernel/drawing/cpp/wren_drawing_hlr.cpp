// Wren drawing kernel — hidden-line removal for one view (PLAN §3: HLRBRep_PolyAlgo drafts,
// HLRBRep_Algo exact output), section cuts and detail clips.
// SPDX-License-Identifier: GPL-3.0-or-later
//
// Part of the amalgamated drawing translation unit (see wren_drawing.h).
//
// Names: every projected curve carries the index of the input edge it comes from, in
// TopExp::MapShapes order of the loaded shape, so the worker can apply `edgeNames[i]`.
//  - Exact: HLRBRep_Data's edges are the edges of the OutLiner's shape (TopExp order of that
//    shape). Edges the OutLiner kept are the input edges themselves; edges it split where an
//    outline ends on them map back through HLRTopoBRep_Data::NewSOldS; internal outlines have no
//    edge (contracts: outlines have no edge name).
//  - Draft: HLRBRep_PolyAlgo reports the input edge of every segment (or the face, for outlines).
//  - Section views: the cut's history (BRepAlgoAPI Modified) maps the cut body's edges and faces
//    back.
// Section views also name the edges of the cut faces (M4.1, ADR-095): such an edge carries the
// input face the cut passes through along it (TopExp order, `faceNames[i]`), found from the edge's
// face ancestors in the cut body: exactly two distinct faces, one of them a cut face, the other
// one a face that maps back to an input face. A step between two cut faces, an edge shared with a
// tool face that is not a cut face (the step of an offset section) or one whose neighbour is
// unknown gets −1. Exact output maps HLR edges back like edge indices (NewSOldS for split edges);
// draft output gets them from PolyAlgo's input edge; slices from the cut faces' own edges.
// Outlines instead carry the index of the input face they outline (TopExp order, so the worker
// applies `faceNames[i]`; ADR-090 amendment, second gate round):
//  - Exact: an outline is an internal edge of one HLRBRep_FaceData. That face is the OutLiner's
//    copy of an input face, and HLRTopoBRep_OutLiner::ProcessFace records both the copy and the
//    outline edge against the input face (HLRTopoBRep_Data::AddOldS). Both records must agree.
//  - Draft: HLRBRep_PolyAlgo::Hide returns the input face of an outline segment.
// A seam that lies on a silhouette names its face as well (and keeps its edge index): the
// outliner drops an outline that coincides with an edge and flags the edge instead, so without
// this one side of a revolved part would have no face in the view through its profile plane.
//  - Exact: the sharp pass draws such a seam from the face it is closed on (FaceIterator OutLine
//    and Double); that face maps back like an outline's.
//  - Draft: PolyAlgo marks the segment `outl`; the edge is a seam when its only face is closed on
//    it (BRep_Tool::IsClosed).
// A face that cannot be determined is −1 (unnamed), never a guess.
// The classification (sharp, smooth, sewn, outline) reproduces HLRBRep_HLRToShape and
// HLRBRep_PolyHLRToShape exactly; they build new 2D edges and drop the link to the input edge,
// which is why their loops are re-implemented here instead of called.

enum EdgeClass { kSharp = 0, kSmooth = 1, kOutline = 2, kSewn = 3 };

const char* edgeClassName(int c) {
  switch (c) {
    case kSmooth: return "smooth";
    case kOutline: return "outline";
    case kSewn: return "sewn";
    default: return "sharp";
  }
}

struct OutCurve {
  bool visible = true;
  int cls = kSharp;
  int index = -1;  // input edge (TopExp order), −1 = none
  int face = -1;   // outlines: input face (TopExp order), −1 = none
  int cutFace = -1;  // section views, edges of a cut face: the input face cut there, −1 = none
  Curve2D curve;
};

struct SectionSpec {
  std::vector<gp_Pnt> cut;
  gp_Dir along;
  gp_Dir look;
  bool slice = false;
  std::vector<int> uncut;  // composed shapes: the parts that are left whole
};

struct ViewRequest {
  ViewFrame frame;
  bool exact = false;
  bool hidden = true;
  bool smooth = true;
  double linearDeflection = 0.1;
  double angularDeflection = 0.35;
  double sampleTolerance = 1e-3;
  bool hasSection = false;
  SectionSpec section;
  bool hasClip = false;
  ClipCircle clip;
};

// ---------------------------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------------------------

bool optBool(const Json& obj, const char* key, bool fallback) {
  const Json* v = obj.get(key);
  if (v == nullptr) return fallback;
  if (v->kind != Json::Kind::Bool) {
    raiseError("INVALID_INPUT", std::string("project: '") + key + "' must be true or false");
  }
  return v->boolean;
}

double optPositive(const Json& obj, const char* key, double fallback) {
  const Json* v = obj.get(key);
  if (v == nullptr) return fallback;
  if (!v->isNumber() || !std::isfinite(v->number) || !(v->number > 0)) {
    raiseError("INVALID_INPUT", std::string("project: '") + key + "' must be a positive number");
  }
  return v->number;
}

gp_XY requireVec2(const Json& obj, const char* key, const char* context) {
  const Json* v = obj.get(key);
  if (v == nullptr || !v->isArray() || v->array.size() != 2) {
    raiseError("INVALID_INPUT", std::string(context) + "." + key + " must be an [x, y] array");
  }
  double xy[2];
  for (int i = 0; i < 2; ++i) {
    const Json& c = *v->array[static_cast<size_t>(i)];
    if (!c.isNumber() || !std::isfinite(c.number)) {
      raiseError("INVALID_INPUT", std::string(context) + "." + key + " must contain finite numbers");
    }
    xy[i] = c.number;
  }
  return gp_XY(xy[0], xy[1]);
}

gp_Dir requireDir(const Json& obj, const char* key, const char* context) {
  const gp_XYZ v = requireVec3(obj, key, context);
  if (v.Modulus() < 1e-12) {
    raiseError("INVALID_INPUT", std::string(context) + "." + key + " must not be a zero vector");
  }
  return gp_Dir(v);
}

// ---------------------------------------------------------------------------------------------
// Composed shapes: several placed parts drawn as one (assemblies, M6 6.6, ADR-118)
// ---------------------------------------------------------------------------------------------

// The parts of a shape HLR runs on, in order. A loaded shape is one part. The edges and faces of a
// composed shape are its parts' own, one part after the other, each in TopExp order: every part
// gets a location of its own, so no two parts share a sub-shape even when they are copies of one
// part at one place.
struct Composition {
  std::vector<TopoDS_Shape> parts;
  std::vector<int> edgeStart;  // parts + 1 entries: part p has edges [edgeStart[p], edgeStart[p+1])
  std::vector<int> faceStart;

  // The part of an input edge or face, or −1.
  int partOfEdge(int edge) const { return partAt(edgeStart, edge); }
  int partOfFace(int face) const { return partAt(faceStart, face); }

 private:
  static int partAt(const std::vector<int>& start, int index) {
    if (index < 0 || start.empty() || index >= start.back()) return -1;
    const auto it = std::upper_bound(start.begin(), start.end(), index);
    return static_cast<int>(it - start.begin()) - 1;
  }
};

// Composed shapes by handle. The façade is single-threaded (whittle_kernel.h).
std::map<ShapeHandle, std::shared_ptr<const Composition>>& compositions() {
  static std::map<ShapeHandle, std::shared_ptr<const Composition>> table;
  return table;
}

std::string composeShapesJson(const Json& j) {
  const Json* parts = j.isObject() ? j.get("parts") : nullptr;
  if (parts == nullptr || !parts->isArray() || parts->array.empty()) {
    raiseError("INVALID_INPUT", "composeShapes: 'parts' must name at least one shape");
  }
  auto composition = std::make_shared<Composition>();
  BRep_Builder builder;
  TopoDS_Compound whole;
  builder.MakeCompound(whole);
  std::string counts;
  int edges = 0;
  int faces = 0;
  for (const JsonPtr& p : parts->array) {
    if (!p->isObject()) raiseError("INVALID_INPUT", "composeShapes: a part must be an object");
    const std::shared_ptr<const ShapeRecord> record = requireShape(optHandle(*p, "shape"));
    gp_Trsf place;
    place.SetDisplacement(gp_Ax3(), gp_Ax3(parseFrame(p->get("frame"))));
    const TopoDS_Shape placed = record->shape.Moved(TopLoc_Location(place));
    builder.Add(whole, placed);
    composition->parts.push_back(placed);
    composition->edgeStart.push_back(edges);
    composition->faceStart.push_back(faces);
    const int e = record->topo().edges.Extent();
    const int f = record->topo().faces.Extent();
    edges += e;
    faces += f;
    if (!counts.empty()) counts.push_back(',');
    counts += "{\"edges\":" + std::to_string(e) + ",\"faces\":" + std::to_string(f) + "}";
  }
  composition->edgeStart.push_back(edges);
  composition->faceStart.push_back(faces);
  ShapeRecord record;
  record.shape = whole;
  record.topoCache = std::make_shared<Topo>(whole);
  if (record.topoCache->edges.Extent() != edges || record.topoCache->faces.Extent() != faces) {
    // The names of the parts would not line up with the shape: never a guess.
    raiseError("INTERNAL", "composeShapes: the parts share faces or edges");
  }
  const ShapeHandle handle = handles().insert(std::move(record));
  compositions()[handle] = std::move(composition);
  return "{\"handle\":" + std::to_string(handle) + ",\"edges\":" + std::to_string(edges) +
         ",\"faces\":" + std::to_string(faces) + ",\"parts\":[" + counts + "]}";
}

ViewRequest parseViewRequest(const Json& j) {
  ViewRequest r;
  const Json* frame = j.get("frame");
  if (frame == nullptr || !frame->isObject()) {
    raiseError("INVALID_INPUT", "project: 'frame' must be an object with x and y");
  }
  const gp_XYZ x0 = requireVec3(*frame, "x", "frame");
  const gp_XYZ y0 = requireVec3(*frame, "y", "frame");
  if (x0.Modulus() < 1e-12) raiseError("INVALID_INPUT", "frame.x must not be a zero vector");
  const gp_XYZ x = x0 / x0.Modulus();
  gp_XYZ y = y0 - x * y0.Dot(x);
  if (y.Modulus() < 1e-9 * std::max(1.0, y0.Modulus())) {
    raiseError("INVALID_INPUT", "frame.x and frame.y must not be parallel");
  }
  y /= y.Modulus();
  r.frame.x = x;
  r.frame.y = y;
  r.frame.z = x.Crossed(y);
  const std::string quality = requireString(j, "quality", "project");
  if (quality != "draft" && quality != "exact") {
    raiseError("INVALID_INPUT", "project: quality must be 'draft' or 'exact'");
  }
  r.exact = quality == "exact";
  r.hidden = optBool(j, "hidden", true);
  r.smooth = optBool(j, "smooth", true);
  r.linearDeflection = optPositive(j, "linearDeflection", r.linearDeflection);
  r.angularDeflection = optPositive(j, "angularDeflection", r.angularDeflection);
  r.sampleTolerance = optPositive(j, "sampleTolerance", r.sampleTolerance);
  if (const Json* s = j.get("section")) {
    if (!s->isObject()) raiseError("INVALID_INPUT", "project: 'section' must be an object");
    const Json* cut = s->get("cut");
    if (cut == nullptr || !cut->isArray() || cut->array.size() < 2) {
      raiseError("INVALID_INPUT", "section.cut needs at least two points");
    }
    for (const JsonPtr& p : cut->array) {
      const Json& v = *p;
      bool good = v.isArray() && v.array.size() == 3;
      for (size_t i = 0; good && i < 3; ++i) {
        good = v.array[i]->isNumber() && std::isfinite(v.array[i]->number);
      }
      if (!good) raiseError("INVALID_INPUT", "section.cut points must be finite [x, y, z] arrays");
      r.section.cut.emplace_back(v.array[0]->number, v.array[1]->number, v.array[2]->number);
    }
    r.section.along = requireDir(*s, "along", "section");
    r.section.look = requireDir(*s, "look", "section");
    const std::string depth = optString(*s, "depth", "full");
    if (depth != "full" && depth != "slice") {
      raiseError("INVALID_INPUT", "section.depth must be 'full' or 'slice'");
    }
    r.section.slice = depth == "slice";
    if (const Json* uncut = s->get("uncut")) {
      if (!uncut->isArray()) raiseError("INVALID_INPUT", "section.uncut must be an array");
      for (const JsonPtr& p : uncut->array) {
        if (!p->isNumber() || !(p->number >= 0) || !(p->number < 1e9) ||
            p->number != std::floor(p->number)) {
          raiseError("INVALID_INPUT", "section.uncut must hold indexes of parts");
        }
        r.section.uncut.push_back(static_cast<int>(p->number));
      }
    }
    r.hasSection = true;
  }
  if (const Json* c = j.get("clip")) {
    if (!c->isObject()) raiseError("INVALID_INPUT", "project: 'clip' must be an object");
    r.clip.c = requireVec2(*c, "center", "clip");
    const Json* radius = c->get("radius");
    if (radius == nullptr || !radius->isNumber() || !std::isfinite(radius->number) ||
        !(radius->number > 0)) {
      raiseError("INVALID_INPUT", "clip.radius must be a positive number");
    }
    r.clip.r = radius->number;
    r.hasClip = true;
  }
  return r;
}

HLRAlgo_Projector projectorFor(const ViewFrame& f) {
  return HLRAlgo_Projector(gp_Ax2(gp::Origin(), gp_Dir(f.z), gp_Dir(f.x)));
}

double elapsedMs(std::chrono::steady_clock::time_point since) {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - since)
      .count();
}

// Input edge index (0-based TopExp order of the loaded shape) of an edge of the shape HLR runs
// on, or −1.
using EdgeOrigin = std::function<int(const TopoDS_Shape&)>;
// Input face index (0-based TopExp order of the loaded shape) of a face of the shape HLR runs on,
// or −1.
using FaceOrigin = std::function<int(const TopoDS_Shape&)>;
// Section views: for an edge of a cut face of the shape HLR runs on, the input face (0-based
// TopExp order of the loaded shape) the cut passes through along it, or −1 (any other edge, a
// step, an unknown neighbour).
using CutFaceOf = std::function<int(const TopoDS_Shape&)>;

// ---------------------------------------------------------------------------------------------
// Exact: HLRBRep_Algo
// ---------------------------------------------------------------------------------------------

struct HlrPiece {
  int edge;  // HLRBRep_Data edge index (1-based)
  int cls;
  bool visible;
  double u1;
  double u2;
  int iface = 0;   // outlines (seams on the silhouette): their HLRBRep_Data face, 1-based; 0 = none
  int index = -1;  // input edge (TopExp order), −1 = none (set before merging)
  int face = -1;   // outlines: input face (TopExp order), −1 = none (set before merging)
  int cutFace = -1;  // cut-face edges: the input face cut there, −1 = none (set before merging)
  // Merge keys (mergePieces): the input edge or −edge, and the 3D curve with its location.
  int group = 0;
  const Geom_Curve* curve = nullptr;
  TopLoc_Location loc;
};

// HLRBRep_HLRToShape::InternalCompound / DrawFace / DrawEdge (OCCT 8.0.1) without building edges.
// typ: 5 sharp, 3 smooth (Rg1Line), 4 sewn (RgNLine), 2 outline; In3d = false.
class ExactCollector {
 public:
  ExactCollector(const occ::handle<HLRBRep_Data>& ds, std::vector<HlrPiece>& out)
      : ds_(ds), out_(out) {}

  void collect(int typ, bool visible) {
    const int ne = ds_->NbEdges();
    const int nf = ds_->NbFaces();
    for (int ie = 1; ie <= ne; ++ie) {
      HLRBRep_EdgeData& ed = ds_->EDataArray().ChangeValue(ie);
      if (ed.Selected() && !ed.Vertical()) {
        ed.Used(false);
        ed.HideCount(0);
      } else {
        ed.Used(true);
      }
    }
    for (int iface = 1; iface <= nf; ++iface) face(visible, typ, iface);
    if (typ >= 3) {
      for (int ie = 1; ie <= ne; ++ie) {
        HLRBRep_EdgeData& ed = ds_->EDataArray().ChangeValue(ie);
        if (!ed.Used()) {
          edge(visible, false, typ, ie, 0);
          ed.Used(true);
        }
      }
    }
  }

 private:
  static int classOf(int typ) {
    switch (typ) {
      case 3: return kSmooth;
      case 4: return kSewn;
      case 2: return kOutline;
      default: return kSharp;
    }
  }

  void face(bool visible, int typ, int iface) {
    HLRBRep_FaceIterator itf;
    for (itf.InitEdge(ds_->FDataArray().ChangeValue(iface)); itf.MoreEdge(); itf.NextEdge()) {
      const int ie = itf.Edge();
      HLRBRep_EdgeData& edf = ds_->EDataArray().ChangeValue(ie);
      if (edf.Used()) continue;
      bool todraw;
      if (typ == 2) {
        todraw = itf.Internal();
      } else if (typ == 3) {
        todraw = edf.Rg1Line() && !edf.RgNLine() && !itf.OutLine();
      } else if (typ == 4) {
        todraw = edf.RgNLine() && !itf.OutLine();
      } else {
        todraw = !itf.IsoLine() && !itf.Internal() && (!edf.Rg1Line() || itf.OutLine());
      }
      if (todraw) {
        // A seam (an edge closed on this face, Double) that an outline coincides with (OutLine):
        // the outliner drops that outline and the sharp pass draws the seam, which then outlines
        // this face too.
        const bool seamOutline = typ == 5 && itf.OutLine() && itf.Double();
        edge(visible, true, typ, ie, typ == 2 || seamOutline ? iface : 0);
        edf.Used(true);
      } else if ((typ > 4 || typ == 2) && (edf.Rg1Line() && !itf.OutLine())) {
        const int hc = edf.HideCount();
        if (hc > 0) {
          edf.Used(true);
        } else {
          edf.HideCount(hc + 1);  // try with another face
        }
      } else {
        edf.Used(true);
      }
    }
  }

  // iface: for outlines (typ 2), the face whose internal edge `ie` is; for a seam on the
  // silhouette, the face it is closed on; 0 otherwise.
  void edge(bool visible, bool inFace, int typ, int ie, int iface) {
    HLRBRep_EdgeData& ed = ds_->EDataArray().ChangeValue(ie);
    bool todraw;
    if (inFace) {
      todraw = true;
    } else if (typ == 3) {
      todraw = ed.Rg1Line() && !ed.RgNLine();
    } else if (typ == 4) {
      todraw = ed.RgNLine();
    } else {
      todraw = !ed.Rg1Line();
    }
    if (!todraw) return;
    double sta = 0;
    double end = 0;
    float tolSta = 0;
    float tolEnd = 0;
    HLRAlgo_EdgeIterator it;
    if (visible) {
      for (it.InitVisible(ed.Status()); it.MoreVisible(); it.NextVisible()) {
        it.Visible(sta, tolSta, end, tolEnd);
        out_.push_back(HlrPiece{ie, classOf(typ), true, sta, end, iface});
      }
    } else {
      for (it.InitHidden(ed.Status()); it.MoreHidden(); it.NextHidden()) {
        it.Hidden(sta, tolSta, end, tolEnd);
        out_.push_back(HlrPiece{ie, classOf(typ), false, sta, end, iface});
      }
    }
  }

  occ::handle<HLRBRep_Data> ds_;
  std::vector<HlrPiece>& out_;
};

// HLR splits an edge's visible (or hidden) part at every outline vertex, and the OutLiner splits
// the edge itself where an outline ends on it, so a rim seen whole comes back in several pieces on
// several HLR edges. Joins pieces of one input edge, class and role that lie on the same 3D curve
// (split edges share their Geom_Curve and its parameters) and meet; on a circle or ellipse also
// across its seam, so a rim seen whole is one curve. Outlines (no input edge) join per HLR edge.
void mergePieces(const occ::handle<HLRBRep_Data>& ds, std::vector<HlrPiece>& pieces) {
  for (HlrPiece& p : pieces) {
    TopLoc_Location loc;
    double f = 0;
    double l = 0;
    const TopoDS_Edge& e = TopoDS::Edge(ds->EdgeMap().FindKey(p.edge));
    const occ::handle<Geom_Curve> c = BRep_Tool::Curve(e, loc, f, l);
    p.curve = c.get();
    p.loc = loc;
    p.group = p.index >= 0 ? p.index : -p.edge;
  }
  std::sort(pieces.begin(), pieces.end(), [](const HlrPiece& a, const HlrPiece& b) {
    if (a.group != b.group) return a.group < b.group;
    if (a.cls != b.cls) return a.cls < b.cls;
    if (a.visible != b.visible) return a.visible > b.visible;
    if (a.face != b.face) return a.face < b.face;
    if (a.cutFace != b.cutFace) return a.cutFace < b.cutFace;
    if (a.curve != b.curve) return std::less<const Geom_Curve*>()(a.curve, b.curve);
    return a.u1 < b.u1;
  });
  auto same = [](const HlrPiece& a, const HlrPiece& b) {
    return a.group == b.group && a.cls == b.cls && a.visible == b.visible && a.face == b.face &&
           a.cutFace == b.cutFace && a.curve != nullptr && a.curve == b.curve &&
           a.loc.IsEqual(b.loc);
  };
  auto touches = [](double u, double v) {
    return std::fabs(u - v) <= 1e-9 * std::max(1.0, std::fabs(u));
  };
  std::vector<HlrPiece> merged;
  merged.reserve(pieces.size());
  for (const HlrPiece& p : pieces) {
    if (!merged.empty() && same(merged.back(), p) && touches(merged.back().u2, p.u1)) {
      merged.back().u2 = std::max(merged.back().u2, p.u2);
    } else {
      merged.push_back(p);
    }
  }
  // Across the seam of a circle or ellipse: [s, a] … [b, s + 2π] → [b, a + 2π].
  std::vector<HlrPiece> out;
  out.reserve(merged.size());
  for (size_t i = 0; i < merged.size();) {
    size_t j = i;
    while (j + 1 < merged.size() && same(merged[j + 1], merged[i])) ++j;
    const GeomAbs_CurveType type =
        ds->EDataArray().Value(merged[i].edge).Geometry().GetCurve().GetType();
    const bool conic = type == GeomAbs_Circle || type == GeomAbs_Ellipse;
    if (j > i && conic && touches(merged[i].u1 + 2 * kPi, merged[j].u2)) {
      HlrPiece wrapped = merged[j];
      wrapped.u2 = merged[i].u2 + 2 * kPi;
      for (size_t k = i + 1; k < j; ++k) out.push_back(merged[k]);
      out.push_back(wrapped);
    } else {
      for (size_t k = i; k <= j; ++k) out.push_back(merged[k]);
    }
    i = j + 1;
  }
  pieces = std::move(out);
}

// Parts that touch along a curved face, or overlap (ADR-118). HLRBRep changes an edge between
// visible and hidden only where it crosses another edge or outline in the view, which is right for
// bodies that keep apart or meet on flat faces. It misses two things an assembly is full of:
//  - an edge that lies on a curved face of another part, as the rim of a hole does on a pin of
//    exactly its diameter: no crossing is found and the rim shows through the pin;
//  - an edge that goes into another part, as the sides of a screw in a tapped hole do: nothing
//    crosses it at that point and the screw shows through the plate.
// The edges concerned, and only those, are worked out again along the line of sight, against every
// face of the composed shape. HLRBRep's own breaks and the points where the edge goes through a
// face are kept as break points; between them the edge is sampled, and a change is bisected.
class LineOfSight {
 public:
  // `parts`: the parts of the shape HLR ran on (after a section cut), null where nothing is left.
  LineOfSight(const std::vector<TopoDS_Shape>& parts, const ViewFrame& frame) : frame_(frame) {
    near_.assign(parts.size(), 0);
    boxes_.resize(parts.size());
    for (size_t p = 0; p < parts.size(); ++p) {
      if (parts[p].IsNull()) continue;
      BRepBndLib::Add(parts[p], boxes_[p], false);
      if (boxes_[p].IsVoid()) continue;
      near_[p] = std::min(0.02, 1e-3 * std::sqrt(boxes_[p].SquareExtent()));
      ShapeMap faces;
      TopExp::MapShapes(parts[p], TopAbs_FACE, faces);
      for (int i = 1; i <= faces.Extent(); ++i) {
        Face f;
        f.part = static_cast<int>(p);
        f.face = TopoDS::Face(faces(i));
        BRepBndLib::Add(f.face, f.box, false);
        if (f.box.IsVoid()) continue;
        f.curved = BRepAdaptor_Surface(f.face, false).GetType() != GeomAbs_Plane;
        f.box.Enlarge(near_[p]);
        double x0, y0, z0, x1, y1, z1;
        f.box.Get(x0, y0, z0, x1, y1, z1);
        for (int k = 0; k < 8; ++k) {
          const gp_XYZ c((k & 1) ? x1 : x0, (k & 2) ? y1 : y0, (k & 4) ? z1 : z0);
          f.min = gp_XY(std::min(f.min.X(), c.Dot(frame.x)), std::min(f.min.Y(), c.Dot(frame.y)));
          f.max = gp_XY(std::max(f.max.X(), c.Dot(frame.x)), std::max(f.max.Y(), c.Dot(frame.y)));
          f.front = std::max(f.front, c.Dot(frame.z));
        }
        faces_.push_back(std::move(f));
      }
    }
  }

  // Works out the visibility of the edges concerned again. `pieces`: visible and hidden ones of
  // every edge. `partOf`: the part of a piece, −1 = unknown (left alone). `faceOf`: the face of the
  // shape an outline outlines, null for every other piece.
  template <typename PartOf, typename FaceOf>
  void apply(const occ::handle<HLRBRep_Data>& ds, std::vector<HlrPiece>& pieces,
             const PartOf& partOf, const FaceOf& faceOf) {
    std::stable_sort(pieces.begin(), pieces.end(), [](const HlrPiece& a, const HlrPiece& b) {
      if (a.edge != b.edge) return a.edge < b.edge;
      return a.cls != b.cls ? a.cls < b.cls : a.u1 < b.u1;
    });
    std::vector<HlrPiece> out;
    out.reserve(pieces.size());
    for (size_t i = 0; i < pieces.size();) {
      size_t j = i;
      while (j < pieces.size() && pieces[j].edge == pieces[i].edge && pieces[j].cls == pieces[i].cls)
        ++j;
      const int part = partOf(pieces[i]);
      std::vector<double> breaks;
      if (part >= 0 && meetsAnother(ds, pieces[i], part, pieces[i].u1, pieces[j - 1].u2, breaks)) {
        lookAt(ds, pieces, i, j, part, faceOf(pieces[i]), breaks, out);
      } else {
        out.insert(out.end(), pieces.begin() + static_cast<long>(i),
                   pieces.begin() + static_cast<long>(j));
      }
      i = j;
    }
    pieces = std::move(out);
  }

 private:
  struct Face {
    int part = 0;
    TopoDS_Face face;
    Bnd_Box box;
    bool curved = false;
    gp_XY min{RealLast(), RealLast()};  // box in the view
    gp_XY max{RealFirst(), RealFirst()};
    double front = RealFirst();  // its nearest depth to the viewer
    std::shared_ptr<IntCurvesFace_Intersector> cross;
  };

  static IntCurvesFace_Intersector& crossing(Face& f) {
    if (f.cross == nullptr) f.cross = std::make_shared<IntCurvesFace_Intersector>(f.face, 1e-7);
    return *f.cross;
  }

  static double distanceTo(const TopoDS_Face& face, const gp_Pnt& p) {
    const BRepAdaptor_Surface s(face, false);
    double u = 0;
    double v = 0;
    switch (s.GetType()) {
      case GeomAbs_Cylinder: ElSLib::Parameters(s.Cylinder(), p, u, v); break;
      case GeomAbs_Cone: ElSLib::Parameters(s.Cone(), p, u, v); break;
      case GeomAbs_Sphere: ElSLib::Parameters(s.Sphere(), p, u, v); break;
      case GeomAbs_Torus: ElSLib::Parameters(s.Torus(), p, u, v); break;
      default: {
        GeomAPI_ProjectPointOnSurf q(p, BRep_Tool::Surface(face));
        return q.NbPoints() > 0 ? q.LowerDistance() : RealLast();
      }
    }
    return s.Value(u, v).Distance(p);
  }

  // Whether the edge, on [u1, u2], lies on a curved face of another part or goes through a face of
  // one; `breaks` gets the parameters where it goes through.
  bool meetsAnother(const occ::handle<HLRBRep_Data>& ds, const HlrPiece& p, int part, double u1,
                    double u2, std::vector<double>& breaks) {
    const BRepAdaptor_Curve& c = ds->EDataArray().Value(p.edge).Geometry().GetCurve();
    constexpr int kProbes = 5;
    gp_Pnt at[kProbes];
    for (int i = 0; i < kProbes; ++i) at[i] = c.Value(u1 + (u2 - u1) * (i + 0.5) / kProbes);
    Bnd_Box box;
    BndLib_Add3dCurve::Add(c, u1, u2, 0, box);
    if (box.IsVoid()) return false;
    occ::handle<BRepAdaptor_Curve> curve;
    bool meets = false;
    std::vector<char> close(boxes_.size(), 0);
    for (size_t k = 0; k < boxes_.size(); ++k) {
      if (static_cast<int>(k) == part || boxes_[k].IsVoid()) continue;
      Bnd_Box b = boxes_[k];
      b.Enlarge(near_[k]);
      close[k] = b.IsOut(box) ? 0 : 1;
    }
    for (Face& f : faces_) {
      if (!close[static_cast<size_t>(f.part)] || f.box.IsOut(box)) continue;
      if (f.curved) {
        bool lies = true;
        const double near = near_[static_cast<size_t>(f.part)];
        for (int i = 0; lies && i < kProbes; ++i) lies = distanceTo(f.face, at[i]) <= near;
        if (lies) {
          meets = true;
          continue;
        }
      }
      if (curve.IsNull()) curve = new BRepAdaptor_Curve(c);
      IntCurvesFace_Intersector& x = crossing(f);
      x.Perform(curve, u1, u2);
      if (!x.IsDone()) continue;
      for (int i = 1; i <= x.NbPnt(); ++i) {
        if (x.Transition(i) == IntCurveSurface_Tangent) continue;
        const double u = x.WParameter(i);
        const double end = 1e-6 * (u2 - u1);
        if (u <= u1 + end || u >= u2 - end) continue;  // it only starts or ends there
        breaks.push_back(u);
        meets = true;
      }
    }
    return meets;
  }

  // Whether something is in front of the edge at `u`. `own`: the face an outline outlines, whose
  // line of sight only grazes it there.
  bool covered(const BRepAdaptor_Curve& c, double u, int part, const TopoDS_Face& own) {
    const gp_Pnt p = c.Value(u);
    const gp_XY at = toView(frame_, p);
    const double depth = p.XYZ().Dot(frame_.z);
    const gp_Lin sight(p, gp_Dir(frame_.z));
    for (Face& f : faces_) {
      if (at.X() < f.min.X() || at.X() > f.max.X() || at.Y() < f.min.Y() || at.Y() > f.max.Y()) {
        continue;
      }
      // Parts that overlap by a hair (a press fit) still show the line where they meet.
      double from = f.part == part ? 1e-4 : 2.5 * near_[static_cast<size_t>(f.part)];
      if (!own.IsNull() && f.part == part && f.face.IsSame(own)) {
        from = 0.02 * std::sqrt(f.box.SquareExtent());
      }
      if (f.front < depth + from) continue;
      IntCurvesFace_Intersector& x = crossing(f);
      x.Perform(sight, from, RealLast());
      if (x.IsDone() && x.NbPnt() > 0) return true;
    }
    return false;
  }

  void lookAt(const occ::handle<HLRBRep_Data>& ds, const std::vector<HlrPiece>& pieces, size_t i,
              size_t j, int part, const TopoDS_Face& own, std::vector<double>& breaks,
              std::vector<HlrPiece>& out) {
    const HlrPiece& like = pieces[i];
    const BRepAdaptor_Curve& c = ds->EDataArray().Value(like.edge).Geometry().GetCurve();
    const double u1 = like.u1;
    const double u2 = pieces[j - 1].u2;
    const double span = u2 - u1;
    if (!(span > 0)) return;
    breaks.push_back(u1);
    breaks.push_back(u2);
    for (size_t k = i; k < j; ++k) {
      breaks.push_back(pieces[k].u1);
      breaks.push_back(pieces[k].u2);
    }
    std::sort(breaks.begin(), breaks.end());
    const bool conic = c.GetType() == GeomAbs_Circle || c.GetType() == GeomAbs_Ellipse;
    const double step = conic ? kPi / 12 : span / 12;
    // Cells between break points, tested in their middle.
    struct Cell {
      double mid;
      double end;
      bool hidden;
    };
    std::vector<Cell> cells;
    for (size_t k = 1; k < breaks.size(); ++k) {
      const double a = breaks[k - 1];
      const double b = breaks[k];
      if (b - a <= 1e-7 * span) continue;
      const int n = std::max(1, static_cast<int>(std::ceil((b - a) / step - 1e-9)));
      for (int m = 0; m < n; ++m) {
        const double mid = a + (b - a) * (m + 0.5) / n;
        cells.push_back(Cell{mid, a + (b - a) * (m + 1) / n, covered(c, mid, part, own)});
      }
    }
    auto emit = [&](double a, double b, bool hidden) {
      if (b - a <= 1e-7 * span) return;  // the line of sight only touched an edge there
      HlrPiece q = like;
      q.u1 = a;
      q.u2 = b;
      q.visible = !hidden;
      out.push_back(q);
    };
    double from = u1;
    for (size_t k = 1; k < cells.size(); ++k) {
      const Cell& before = cells[k - 1];
      if (before.hidden == cells[k].hidden) continue;
      double a = before.mid;
      double b = cells[k].mid;
      // The change is mostly at the break point between the two.
      const double tiny = 1e-6 * span;
      if (covered(c, before.end - tiny, part, own) == before.hidden &&
          covered(c, before.end + tiny, part, own) != before.hidden) {
        a = b = before.end;
      }
      const double lo = a;
      const double hi = b;
      while (b - a > 1e-8 * span) {
        const double m = 0.5 * (a + b);
        (covered(c, m, part, own) == before.hidden ? a : b) = m;
      }
      // The tolerance of `covered` moves a change a little: put it back on the break point it is of.
      const gp_XY at = toView(frame_, c.Value(b));
      double nearest = 5 * *std::max_element(near_.begin(), near_.end());
      for (auto it = std::lower_bound(breaks.begin(), breaks.end(), lo);
           it != breaks.end() && *it <= hi; ++it) {
        const double off = (toView(frame_, c.Value(*it)) - at).Modulus();
        if (off < nearest) {
          nearest = off;
          b = *it;
        }
      }
      emit(from, b, before.hidden);
      from = b;
    }
    if (!cells.empty()) emit(from, u2, cells.back().hidden);
  }

  ViewFrame frame_;
  std::vector<Bnd_Box> boxes_;  // by part
  std::vector<double> near_;    // mm, by part: this close to a curved face of it is on the face
  std::vector<Face> faces_;
};

void runExact(const TopoDS_Shape& shape, const ViewRequest& req, const EdgeOrigin& originOf,
              const FaceOrigin& faceOriginOf, const CutFaceOf& cutFaceOf,
              const Composition* composition, const std::vector<TopoDS_Shape>& parts,
              std::vector<OutCurve>& out) {
  occ::handle<HLRBRep_Algo> algo = new HLRBRep_Algo();
  algo->Add(shape);
  algo->Projector(projectorFor(req.frame));
  algo->Update();
  algo->Hide();
  const occ::handle<HLRBRep_Data> ds = algo->DataStructure();
  if (ds.IsNull() || algo->NbShapes() < 1) {
    raiseError("OPERATION_FAILED", "Hidden-line removal failed for this view");
  }
  // HLRBRep_InternalAlgo::Update swallows an exception while outlining a shape and loads it empty;
  // an empty result for a shape with edges is a failure, never an empty view.
  if (ds->NbEdges() == 0) {
    TopExp_Explorer any(shape, TopAbs_EDGE);
    if (any.More()) {
      raiseError("OPERATION_FAILED", "Hidden-line removal failed for this view",
                 "Try the draft quality, or a slightly different view direction.");
    }
    return;
  }
  const occ::handle<HLRTopoBRep_OutLiner>& outliner = algo->ShapeBounds(1).Shape();
  HLRTopoBRep_Data& topoData = outliner->DataStructure();

  std::vector<HlrPiece> pieces;
  ExactCollector collector(ds, pieces);
  const int types[] = {5, 2, 3, 4};
  for (const int typ : types) {
    if (!req.smooth && (typ == 3 || typ == 4)) continue;
    collector.collect(typ, true);
    // LineOfSight needs both: a hidden piece may turn out visible.
    if (req.hidden || composition != nullptr) collector.collect(typ, false);
  }

  std::vector<int> originOfDs(static_cast<size_t>(ds->NbEdges()) + 1, -2);
  auto inputIndex = [&](int ie) {
    int& cached = originOfDs[static_cast<size_t>(ie)];
    if (cached != -2) return cached;
    const TopoDS_Shape& e = ds->EdgeMap().FindKey(ie);
    int idx = originOf(e);
    if (idx < 0) {
      const TopoDS_Shape old = topoData.NewSOldS(e);
      if (!old.IsNull() && old.ShapeType() == TopAbs_EDGE && !old.IsSame(e)) idx = originOf(old);
    }
    cached = idx;
    return idx;
  };
  // The input face cut along an HLRBRep_Data edge (section views), mapped back like inputIndex:
  // the edge itself, or the edge the OutLiner split it from.
  std::vector<int> cutFaceOfDs(static_cast<size_t>(ds->NbEdges()) + 1, -2);
  auto inputCutFace = [&](int ie) {
    int& cached = cutFaceOfDs[static_cast<size_t>(ie)];
    if (cached != -2) return cached;
    const TopoDS_Shape& e = ds->EdgeMap().FindKey(ie);
    int idx = cutFaceOf(e);
    if (idx < 0) {
      const TopoDS_Shape old = topoData.NewSOldS(e);
      if (!old.IsNull() && old.ShapeType() == TopAbs_EDGE && !old.IsSame(e)) idx = cutFaceOf(old);
    }
    cached = idx;
    return idx;
  };
  // The input face of an HLRBRep_Data face: the OutLiner's copy maps back to it
  // (HLRTopoBRep_OutLiner::ProcessFace, AddOldS). −1 when unknown.
  const int nbFaces = ds->NbFaces();
  auto inputFaceOf = [&](int iface) {
    if (iface < 1 || iface > nbFaces || iface > ds->FaceMap().Extent()) return -1;
    const TopoDS_Shape old = topoData.NewSOldS(ds->FaceMap().FindKey(iface));
    return !old.IsNull() && old.ShapeType() == TopAbs_FACE ? faceOriginOf(old) : -1;
  };
  // An outline's input face, from the face it is internal to and from the outline edge itself
  // (ProcessFace records both against the input face). Either alone is enough; if both are known
  // they must agree. −1 when neither is known.
  auto outlineFace = [&](const HlrPiece& p) {
    const int byFace = inputFaceOf(p.iface);
    int byEdge = -1;
    const TopoDS_Shape old = topoData.NewSOldS(ds->EdgeMap().FindKey(p.edge));
    if (!old.IsNull() && old.ShapeType() == TopAbs_FACE) byEdge = faceOriginOf(old);
    if (byFace >= 0 && byEdge >= 0) return byFace == byEdge ? byFace : -1;
    return byFace >= 0 ? byFace : byEdge;
  };
  for (HlrPiece& p : pieces) {
    if (p.cls == kOutline) {
      p.index = -1;
      p.face = outlineFace(p);
      p.cutFace = -1;
    } else {
      p.index = inputIndex(p.edge);
      // A seam on the silhouette: the face it is closed on (it has no other).
      p.face = inputFaceOf(p.iface);
      p.cutFace = inputCutFace(p.edge);
    }
  }
  if (composition != nullptr) {
    LineOfSight sight(parts, req.frame);
    sight.apply(
        ds, pieces,
        [&](const HlrPiece& p) {
          const int byEdge = composition->partOfEdge(p.index);
          return byEdge >= 0 ? byEdge : composition->partOfFace(p.face >= 0 ? p.face : p.cutFace);
        },
        [&](const HlrPiece& p) {
          if (p.face < 0 || p.iface < 1 || p.iface > ds->FaceMap().Extent()) return TopoDS_Face();
          const TopoDS_Shape old = topoData.NewSOldS(ds->FaceMap().FindKey(p.iface));
          return !old.IsNull() && old.ShapeType() == TopAbs_FACE ? TopoDS::Face(old)
                                                                 : TopoDS_Face();
        });
    if (!req.hidden) {
      pieces.erase(std::remove_if(pieces.begin(), pieces.end(),
                                  [](const HlrPiece& p) { return !p.visible; }),
                   pieces.end());
    }
  }
  mergePieces(ds, pieces);

  std::vector<Curve2D> curves;
  for (const HlrPiece& p : pieces) {
    curves.clear();
    const HLRBRep_EdgeData& ed = ds->EDataArray().Value(p.edge);
    projectSegment(ed.Geometry().GetCurve(), p.u1, p.u2, req.frame, req.sampleTolerance, curves);
    for (Curve2D& c : curves) {
      OutCurve oc;
      oc.visible = p.visible;
      oc.cls = p.cls;
      oc.index = p.index;
      oc.face = p.face;
      oc.cutFace = p.cutFace;
      oc.curve = std::move(c);
      out.push_back(std::move(oc));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Draft: HLRBRep_PolyAlgo
// ---------------------------------------------------------------------------------------------

// Joins segments that share end points (bit-identical: PolyAlgo's neighbouring segments share
// their nodes) into chains.
std::vector<std::vector<gp_XY>> chainSegments(const std::vector<std::pair<gp_XY, gp_XY>>& segs) {
  std::map<std::pair<double, double>, int> ids;
  std::vector<gp_XY> nodes;
  std::vector<std::vector<int>> adjacent;
  std::vector<std::pair<int, int>> edges;
  auto node = [&](const gp_XY& p) {
    const auto key = std::make_pair(p.X(), p.Y());
    auto it = ids.find(key);
    if (it != ids.end()) return it->second;
    const int id = static_cast<int>(nodes.size());
    ids.emplace(key, id);
    nodes.push_back(p);
    adjacent.emplace_back();
    return id;
  };
  for (const auto& s : segs) {
    const int a = node(s.first);
    const int b = node(s.second);
    if (a == b) continue;
    const int e = static_cast<int>(edges.size());
    edges.emplace_back(a, b);
    adjacent[static_cast<size_t>(a)].push_back(e);
    adjacent[static_cast<size_t>(b)].push_back(e);
  }
  std::vector<char> used(edges.size(), 0);
  std::vector<std::vector<gp_XY>> chains;
  auto walk = [&](int start, int firstEdge) {
    std::vector<gp_XY> chain{nodes[static_cast<size_t>(start)]};
    int at = start;
    int e = firstEdge;
    while (e >= 0) {
      used[static_cast<size_t>(e)] = 1;
      const auto& ab = edges[static_cast<size_t>(e)];
      at = ab.first == at ? ab.second : ab.first;
      chain.push_back(nodes[static_cast<size_t>(at)]);
      e = -1;
      const auto& adj = adjacent[static_cast<size_t>(at)];
      if (adj.size() != 2) break;  // an end or a branch point
      for (int next : adj) {
        if (!used[static_cast<size_t>(next)]) e = next;
      }
    }
    chains.push_back(std::move(chain));
  };
  for (size_t n = 0; n < nodes.size(); ++n) {
    if (adjacent[n].size() == 2) continue;
    for (int e : adjacent[n]) {
      if (!used[static_cast<size_t>(e)]) walk(static_cast<int>(n), e);
    }
  }
  for (size_t e = 0; e < edges.size(); ++e) {
    if (!used[e]) walk(edges[e].first, static_cast<int>(e));  // closed loops
  }
  return chains;
}

void runDraft(const TopoDS_Shape& shape, const ViewRequest& req, const EdgeOrigin& originOf,
              const FaceOrigin& faceOriginOf, const CutFaceOf& cutFaceOf,
              std::vector<OutCurve>& out) {
#if defined(__EMSCRIPTEN_PTHREADS__)
  const bool parallel = true;
#else
  const bool parallel = false;
#endif
  // Keeps a finer triangulation from an earlier view; the shape belongs to the drawing worker.
  BRepMesh_IncrementalMesh mesher(shape, req.linearDeflection, false, req.angularDeflection,
                                  parallel);
  if (!mesher.IsDone()) raiseError("OPERATION_FAILED", "Tessellating the part for the draft failed");

  occ::handle<HLRBRep_PolyAlgo> algo = new HLRBRep_PolyAlgo();
  algo->Projector(projectorFor(req.frame));
  algo->Load(shape);
  algo->Update();
  const gp_Trsf& T = algo->Projector().Transformation();

  // Group key: visible, class, input edge, outlined face (outlines of different faces stay apart,
  // and a seam's segments on the silhouette apart from its others), input face cut along the edge
  // (section views: cut edges of different faces stay apart, though none has an input edge).
  using Key = std::tuple<bool, int, int, int, int>;
  std::map<Key, std::vector<std::pair<gp_XY, gp_XY>>> groups;
  ShapeMap outlineFaces;
  // By outlineFaces index (1-based; 0 = outlines no face): the input face, or −1.
  std::vector<int> outlineFaceOrigin{-1};
  auto faceKey = [&](const TopoDS_Shape& f) {
    const int key = outlineFaces.Add(f);
    if (key == static_cast<int>(outlineFaceOrigin.size())) {
      outlineFaceOrigin.push_back(!f.IsNull() && f.ShapeType() == TopAbs_FACE ? faceOriginOf(f)
                                                                              : -1);
    }
    return key;
  };
  // Seams on the silhouette: PolyAlgo marks a segment `outl` when the triangles on its two sides
  // face opposite ways. On a seam (an edge closed on its only face) that segment outlines the face.
  ShapeListMap edgeFaces;
  auto seamFaceOf = [&](const TopoDS_Shape& e) {
    TopoDS_Shape none;
    if (e.IsNull() || e.ShapeType() != TopAbs_EDGE) return none;
    if (edgeFaces.IsEmpty()) {
      TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
    }
    const int i = edgeFaces.FindIndex(e);
    if (i < 1) return none;
    TopoDS_Shape face;
    for (const TopoDS_Shape& f : edgeFaces(i)) {
      if (face.IsNull()) {
        face = f;
      } else if (!face.IsSame(f)) {
        return none;  // between two faces: not a seam
      }
    }
    if (face.IsNull() || !BRep_Tool::IsClosed(TopoDS::Edge(e), TopoDS::Face(face))) return none;
    return face;
  };
  HLRAlgo_EdgeStatus status;
  TopoDS_Shape S;
  bool reg1 = false;
  bool regn = false;
  bool outl = false;
  bool intl = false;
  double sta = 0;
  double end = 0;
  float tolSta = 0;
  float tolEnd = 0;
  for (algo->InitHide(); algo->MoreHide(); algo->NextHide()) {
    HLRAlgo_BiPoint::PointsT& pts = algo->Hide(status, S, reg1, regn, outl, intl);
    // HLRBRep_PolyHLRToShape::InternalCompound classification.
    int cls;
    if (intl) {
      cls = kOutline;
    } else if (reg1 && !regn && !outl) {
      cls = kSmooth;
    } else if (regn && !outl) {
      cls = kSewn;
    } else {
      cls = kSharp;  // !intl && (!reg1 || outl)
    }
    if (!req.smooth && (cls == kSmooth || cls == kSewn)) continue;
    gp_XYZ p1 = pts.Pnt1;
    gp_XYZ p2 = pts.Pnt2;
    T.Transforms(p1);
    T.Transforms(p2);
    const gp_XY a(p1.X(), p1.Y());
    const gp_XY b(p2.X(), p2.Y());
    const gp_XY d = b - a;
    if (d.Modulus() <= 1e-10) continue;
    auto at = [&](double t) { return t <= 0 ? a : (t >= 1 ? b : a + d * t); };
    int index = -1;
    int face = 0;
    int cutFace = -1;
    if (intl) {
      // S is the face of the loaded shape the outline segment lies on (PolyAlgo's face map).
      face = faceKey(S);
    } else {
      index = originOf(S);
      cutFace = cutFaceOf(S);
      if (outl) {
        const TopoDS_Shape seamFace = seamFaceOf(S);
        if (!seamFace.IsNull()) face = faceKey(seamFace);
      }
    }
    HLRAlgo_EdgeIterator it;
    for (it.InitVisible(status); it.MoreVisible(); it.NextVisible()) {
      it.Visible(sta, tolSta, end, tolEnd);
      groups[Key(true, cls, index, face, cutFace)].emplace_back(at(sta), at(end));
    }
    if (req.hidden) {
      for (it.InitHidden(status); it.MoreHidden(); it.NextHidden()) {
        it.Hidden(sta, tolSta, end, tolEnd);
        groups[Key(false, cls, index, face, cutFace)].emplace_back(at(sta), at(end));
      }
    }
  }
  for (const auto& g : groups) {
    for (std::vector<gp_XY>& chain : chainSegments(g.second)) {
      OutCurve oc;
      oc.visible = std::get<0>(g.first);
      oc.cls = std::get<1>(g.first);
      oc.index = std::get<2>(g.first);
      oc.face = outlineFaceOrigin[static_cast<size_t>(std::get<3>(g.first))];
      oc.cutFace = std::get<4>(g.first);
      if (chain.size() == 2) {
        oc.curve = makeLine(chain[0], chain[1]);
      } else {
        oc.curve.kind = Curve2D::Kind::Polyline;
        oc.curve.points = std::move(chain);
      }
      out.push_back(std::move(oc));
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Section views
// ---------------------------------------------------------------------------------------------

using ShapeIndex = NCollection_DataMap<TopoDS_Shape, int, TopTools_ShapeMapHasher>;

int indexIn(const ShapeIndex& map, const TopoDS_Shape& s) {
  const int* i = s.IsNull() ? nullptr : map.Seek(s);
  return i == nullptr ? -1 : *i;
}

struct CutFace {
  int segment;  // cut-line segment
  int part;     // the part it cuts through (0 for a loaded shape)
  TopoDS_Face face;
};

struct SectionCut {
  TopoDS_Shape result;
  std::vector<TopoDS_Shape> parts;  // by part: what is left of it, null = nothing
  ShapeIndex edgeOrigin;            // result edge → input edge
  ShapeIndex faceOrigin;            // result face → input face
  // Edges of the cut faces → the input face the cut passes through along them (its other face's
  // faceOrigin). A step between two cut faces, an edge shared with a tool's step face and one with
  // an unknown neighbour are not in it.
  ShapeIndex edgeCutFace;
  std::vector<CutFace> faces;
};

// Cuts one part with the section's tools and records where its faces and edges come from. `whole`:
// it is not cut, whatever the tools reach.
void cutPart(const Composition& composition, size_t p, bool whole, const ShapeMap& inputEdges,
             const ShapeMap& inputFaces, const ShapeList& tools, const std::vector<Bnd_Box>& reach,
             const std::vector<std::pair<int, TopoDS_Shape>>& segmentFaces, SectionCut& cut) {
  const TopoDS_Shape& shape = composition.parts[p];
  const int e0 = composition.edgeStart[p];
  const int e1 = composition.edgeStart[p + 1];
  const int f0 = composition.faceStart[p];
  const int f1 = composition.faceStart[p + 1];
  if (!whole && composition.parts.size() > 1) {
    Bnd_Box box;
    BRepBndLib::Add(shape, box);
    whole = std::all_of(reach.begin(), reach.end(),
                        [&](const Bnd_Box& r) { return r.IsOut(box); });
  }
  if (whole) {
    cut.parts[p] = shape;
    for (int i = e0; i < e1; ++i) cut.edgeOrigin.Bind(inputEdges(i + 1), i);
    for (int i = f0; i < f1; ++i) cut.faceOrigin.Bind(inputFaces(i + 1), i);
    return;
  }
  ShapeList args;
  args.Append(shape);
  BRepAlgoAPI_BooleanOperation bop;
  bop.SetOperation(BOPAlgo_CUT);
  bop.SetArguments(args);
  bop.SetTools(tools);
  bop.SetNonDestructive(true);  // the loaded shape stays cached for other views
#if defined(__EMSCRIPTEN_PTHREADS__)
  bop.SetRunParallel(true);
#else
  bop.SetRunParallel(false);
#endif
  bop.Build();
  if (bop.HasErrors() || !bop.IsDone()) {
    std::ostringstream diag;
    bop.DumpErrors(diag);
    raiseError("OPERATION_FAILED", "The section cut failed",
               "Move the cut line slightly; it may run exactly along a face or an edge.",
               diag.str());
  }
  const TopoDS_Shape result = bop.Shape();
  const Topo rt(result);
  if (rt.faces.Extent() == 0) return;  // nothing of it is left
  cut.parts[p] = result;
  // Images of an input sub-shape in the result: itself when it was not touched, and its pieces.
  auto images = [&](const TopoDS_Shape& s, const ShapeMap& in, int i, ShapeIndex& origin) {
    if (in.Contains(s)) origin.Bind(s, i);
    for (const TopoDS_Shape& m : bop.Modified(s)) {
      if (in.Contains(m)) origin.Bind(m, i);
    }
  };
  for (int i = e0; i < e1; ++i) images(inputEdges(i + 1), rt.edges, i, cut.edgeOrigin);
  // Faces likewise, so the far half of a cut cylinder keeps its outline's face name.
  for (int i = f0; i < f1; ++i) images(inputFaces(i + 1), rt.faces, i, cut.faceOrigin);

  ShapeMap cutFaces;
  const size_t firstFace = cut.faces.size();
  auto cutFace = [&](int segment, const TopoDS_Shape& f) {
    if (f.ShapeType() != TopAbs_FACE || !rt.faces.Contains(f)) return;
    cut.faces.push_back(CutFace{segment, static_cast<int>(p), TopoDS::Face(f)});
    cutFaces.Add(f);
  };
  for (const auto& sf : segmentFaces) {
    const ShapeList& pieces = bop.Modified(sf.second);
    if (pieces.IsEmpty()) cutFace(sf.first, sf.second);
    for (const TopoDS_Shape& m : pieces) cutFace(sf.first, m);
  }
  // Names for the cut faces' edges (ADR-095): an edge of a cut face between exactly two distinct
  // faces of the result, the other one not a cut face and mapped back to an input face, carries
  // that input face. Anything else has none; never a guess.
  ShapeListMap edgeFaces;
  TopExp::MapShapesAndAncestors(result, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  for (size_t k = firstFace; k < cut.faces.size(); ++k) {
    for (TopExp_Explorer ex(cut.faces[k].face, TopAbs_EDGE); ex.More(); ex.Next()) {
      const TopoDS_Shape& e = ex.Current();
      const int ai = edgeFaces.FindIndex(e);
      if (ai < 1) continue;
      // The distinct faces on the edge (a face is listed twice on its seam).
      std::vector<TopoDS_Shape> around;
      for (const TopoDS_Shape& f : edgeFaces(ai)) {
        bool seen = false;
        for (const TopoDS_Shape& g : around) seen = seen || g.IsSame(f);
        if (!seen) around.push_back(f);
      }
      if (around.size() != 2) continue;
      const bool cut0 = cutFaces.Contains(around[0]);
      if (cut0 == cutFaces.Contains(around[1])) continue;
      const int named = indexIn(cut.faceOrigin, cut0 ? around[1] : around[0]);
      if (named >= 0) cut.edgeCutFace.Bind(e, named);
    }
  }
}

// Cuts away the material on the viewer's side of the cutting surface: the cut line swept along
// `along`. Each segment P_i P_{i+1} not parallel to the viewing direction gets one prism tool, the
// quad (P_i, P_{i+1}, P_{i+1} − L·w, P_i − L·w) swept through the part, where w is the viewing
// direction in the cut-line plane; the first and last segments are extended past the part. The
// union of the quads is everything on the viewer's side of the line, so full, offset (stepped)
// and half (L-shaped) sections need no special cases, and a step parallel to the viewing
// direction cuts nothing of its own. The cut faces are the images of the tools' segment faces.
//
// Every part of a composed shape is cut by itself, with the same tools: parts that touch or overlap
// slightly are no valid argument of one boolean operation (OCCT then cuts some and leaves others),
// and cut together their contact faces would leave lines on each other. A part that no tool reaches
// stays as it is, and so does one in `spec.uncut` (ISO 128: shafts and bolts are not cut lengthwise).
// A slice shows cut faces only, so the parts left whole are not in it.
SectionCut cutForSection(const TopoDS_Shape& shape, const ShapeMap& inputEdges,
                         const ShapeMap& inputFaces, const Composition& composition,
                         const SectionSpec& spec) {
  Bnd_Box box;
  BRepBndLib::Add(shape, box);
  if (box.IsVoid()) raiseError("INVALID_INPUT", "The part is empty; there is nothing to section");
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  const double diag = gp_Pnt(x0, y0, z0).Distance(gp_Pnt(x1, y1, z1));
  const double big = 2 * diag + 10;
  const gp_XYZ a = spec.along.XYZ();
  gp_XYZ w = spec.look.XYZ() - a * spec.look.XYZ().Dot(a);
  if (w.Modulus() < 1e-9) {
    raiseError("INVALID_INPUT", "The section's viewing direction runs along the cutting surface",
               "Look at the cut from one of its sides.");
  }
  w /= w.Modulus();
  double sMin = RealLast();
  double sMax = RealFirst();
  for (int i = 0; i < 8; ++i) {
    const gp_XYZ corner((i & 1) ? x1 : x0, (i & 2) ? y1 : y0, (i & 4) ? z1 : z0);
    sMin = std::min(sMin, corner.Dot(a));
    sMax = std::max(sMax, corner.Dot(a));
  }
  const double s0 = sMin - big;
  const gp_Vec sweep(a * (sMax - sMin + 2 * big));
  std::vector<gp_XYZ> pts;
  for (const gp_Pnt& p : spec.cut) pts.push_back(p.XYZ() + a * (s0 - p.XYZ().Dot(a)));

  ShapeList tools;
  std::vector<std::pair<int, TopoDS_Shape>> segmentFaces;
  const size_t n = pts.size();
  for (size_t i = 0; i + 1 < n; ++i) {
    const gp_XYZ d = pts[i + 1] - pts[i];
    const double len = d.Modulus();
    if (len < 1e-9) continue;
    const gp_XYZ dir = d / len;
    if ((dir - w * dir.Dot(w)).Modulus() < 1e-6) continue;  // a step along the viewing direction
    const gp_XYZ A = i == 0 ? pts[i] - dir * big : pts[i];
    const gp_XYZ B = i + 2 == n ? pts[i + 1] + dir * big : pts[i + 1];
    const gp_Pnt pA(A);
    const gp_Pnt pB(B);
    BRepBuilderAPI_MakePolygon poly(pA, pB, gp_Pnt(B - w * big), gp_Pnt(A - w * big), true);
    if (!poly.IsDone()) raiseError("INVALID_INPUT", "The section's cut line is degenerate");
    const TopoDS_Wire wire = poly.Wire();
    TopoDS_Edge segmentEdge;
    for (TopExp_Explorer ex(wire, TopAbs_EDGE); ex.More(); ex.Next()) {
      TopoDS_Vertex v1, v2;
      TopExp::Vertices(TopoDS::Edge(ex.Current()), v1, v2);
      const gp_Pnt q1 = BRep_Tool::Pnt(v1);
      const gp_Pnt q2 = BRep_Tool::Pnt(v2);
      if ((q1.Distance(pA) < 1e-7 && q2.Distance(pB) < 1e-7) ||
          (q1.Distance(pB) < 1e-7 && q2.Distance(pA) < 1e-7)) {
        segmentEdge = TopoDS::Edge(ex.Current());
      }
    }
    BRepBuilderAPI_MakeFace face(wire, true);
    if (!face.IsDone() || segmentEdge.IsNull()) {
      raiseError("INVALID_INPUT", "The section's cut line is degenerate");
    }
    BRepPrimAPI_MakePrism prism(face.Face(), sweep, false, true);
    if (!prism.IsDone()) raiseError("OPERATION_FAILED", "Could not build the section's cutting tool");
    TopoDS_Shape tool = prism.Shape();
    if (solidVolume(tool) < 0) tool.Reverse();
    for (const TopoDS_Shape& g : prism.Generated(segmentEdge)) {
      if (g.ShapeType() == TopAbs_FACE) segmentFaces.emplace_back(static_cast<int>(i), g);
    }
    tools.Append(tool);
  }
  if (tools.IsEmpty()) {
    raiseError("INVALID_INPUT", "The section's cut line runs along the viewing direction",
               "Draw the cut line across the part.");
  }

  std::vector<Bnd_Box> reach;
  for (const TopoDS_Shape& t : tools) {
    reach.emplace_back();
    BRepBndLib::Add(t, reach.back());
  }
  SectionCut cut;
  const size_t count = composition.parts.size();
  std::vector<bool> whole(count, false);
  for (const int p : spec.uncut) {
    if (static_cast<size_t>(p) >= count) {
      raiseError("INVALID_INPUT", "section.uncut names a part the shape does not have");
    }
    whole[static_cast<size_t>(p)] = true;
  }
  cut.parts.resize(count);
  for (size_t p = 0; p < count; ++p) {
    cutPart(composition, p, whole[p], inputEdges, inputFaces, tools, reach, segmentFaces, cut);
  }
  if (count == 1) {
    cut.result = cut.parts[0];
  } else {
    BRep_Builder builder;
    TopoDS_Compound left;
    builder.MakeCompound(left);
    bool any = false;
    for (const TopoDS_Shape& p : cut.parts) {
      if (p.IsNull()) continue;
      builder.Add(left, p);
      any = true;
    }
    if (any) cut.result = left;
  }
  if (cut.result.IsNull()) {
    raiseError("INVALID_INPUT",
               count == 1 ? "The section removes the whole part"
                          : "The section removes the whole assembly",
               "Look at the cut from the other side.");
  }
  return cut;
}

// A face's loops in the view plane: the outer wire first, then the holes; curves in wire order and
// direction (arcs and ellipses keep their counter-clockwise form).
std::vector<std::vector<Curve2D>> faceLoops(const TopoDS_Face& face, const ViewFrame& f,
                                            double tol) {
  std::vector<std::vector<Curve2D>> loops;
  const TopoDS_Wire outer = BRepTools::OuterWire(face);
  std::vector<TopoDS_Wire> wires;
  if (!outer.IsNull()) wires.push_back(outer);
  for (TopExp_Explorer ex(face, TopAbs_WIRE); ex.More(); ex.Next()) {
    if (!outer.IsNull() && ex.Current().IsSame(outer)) continue;
    wires.push_back(TopoDS::Wire(ex.Current()));
  }
  for (const TopoDS_Wire& wire : wires) {
    std::vector<Curve2D> loop;
    for (BRepTools_WireExplorer wex(wire, face); wex.More(); wex.Next()) {
      const TopoDS_Edge& e = wex.Current();
      if (BRep_Tool::Degenerated(e)) continue;
      BRepAdaptor_Curve c(e);
      std::vector<Curve2D> pieces;
      projectSegment(c, c.FirstParameter(), c.LastParameter(), f, tol, pieces);
      if (wex.Orientation() == TopAbs_REVERSED) {
        std::reverse(pieces.begin(), pieces.end());
        for (Curve2D& p : pieces) reverseCurve(p);
      }
      for (Curve2D& p : pieces) loop.push_back(std::move(p));
    }
    if (!loop.empty()) loops.push_back(std::move(loop));
  }
  return loops;
}

// ---------------------------------------------------------------------------------------------
// One view
// ---------------------------------------------------------------------------------------------

// `composed`: the parts of a composed shape, null for a loaded one.
std::string projectViewJson(const ShapeRecord& record, const Composition* composed,
                            const ViewRequest& req) {
  const ShapeMap& inputEdges = record.topo().edges;
  const ShapeMap& inputFaces = record.topo().faces;
  std::vector<OutCurve> curves;
  struct SectionFace {
    int segment;
    int part;
    std::vector<std::vector<Curve2D>> loops;
  };
  std::vector<SectionFace> sectionFaces;
  double cutMs = 0;
  double hlrMs = 0;
  int edges = inputEdges.Extent();
  int faces = record.topo().faces.Extent();

  TopoDS_Shape target = record.shape;
  EdgeOrigin originOf = [&](const TopoDS_Shape& e) { return inputEdges.FindIndex(e) - 1; };
  FaceOrigin faceOriginOf = [&](const TopoDS_Shape& f) { return inputFaces.FindIndex(f) - 1; };
  CutFaceOf cutFaceOf = [](const TopoDS_Shape&) { return -1; };
  std::vector<TopoDS_Shape> parts;
  if (composed != nullptr) parts = composed->parts;
  SectionCut cut;
  if (req.hasSection) {
    const auto t0 = std::chrono::steady_clock::now();
    Composition whole;
    if (composed == nullptr) {
      whole.parts = {record.shape};
      whole.edgeStart = {0, edges};
      whole.faceStart = {0, faces};
    }
    cut = cutForSection(record.shape, inputEdges, inputFaces, composed ? *composed : whole,
                        req.section);
    cutMs = elapsedMs(t0);
    target = cut.result;
    parts = cut.parts;
    const Topo resultTopo(cut.result);
    edges = resultTopo.edges.Extent();
    faces = resultTopo.faces.Extent();
    originOf = [&cut](const TopoDS_Shape& e) { return indexIn(cut.edgeOrigin, e); };
    faceOriginOf = [&cut](const TopoDS_Shape& f) { return indexIn(cut.faceOrigin, f); };
    cutFaceOf = [&cut](const TopoDS_Shape& e) { return indexIn(cut.edgeCutFace, e); };
    // Cut faces, ordered per segment by the centre of their box in the view (x, then y).
    std::vector<std::tuple<int, double, double, size_t>> order;
    for (size_t i = 0; i < cut.faces.size(); ++i) {
      Bnd_Box fb;
      BRepBndLib::Add(cut.faces[i].face, fb);
      double fx0, fy0, fz0, fx1, fy1, fz1;
      fb.Get(fx0, fy0, fz0, fx1, fy1, fz1);
      const gp_XY c = toView(req.frame, gp_Pnt(0.5 * (fx0 + fx1), 0.5 * (fy0 + fy1),
                                               0.5 * (fz0 + fz1)));
      order.emplace_back(cut.faces[i].segment, std::round(c.X() * 1e6) / 1e6,
                         std::round(c.Y() * 1e6) / 1e6, i);
    }
    std::sort(order.begin(), order.end());
    for (const auto& o : order) {
      const CutFace& f = cut.faces[std::get<3>(o)];
      sectionFaces.push_back(
          SectionFace{f.segment, f.part, faceLoops(f.face, req.frame, req.sampleTolerance)});
    }
  }

  const auto t1 = std::chrono::steady_clock::now();
  if (req.hasSection && req.section.slice) {
    // The cut faces only: their boundaries, all visible (they face the viewer).
    ShapeMap seen;
    for (const CutFace& sf : cut.faces) {
      for (TopExp_Explorer ex(sf.face, TopAbs_EDGE); ex.More(); ex.Next()) {
        const TopoDS_Edge& e = TopoDS::Edge(ex.Current());
        if (BRep_Tool::Degenerated(e) || seen.Contains(e)) continue;
        seen.Add(e);
        BRepAdaptor_Curve c(e);
        std::vector<Curve2D> pieces;
        projectSegment(c, c.FirstParameter(), c.LastParameter(), req.frame, req.sampleTolerance,
                       pieces);
        const int named = cutFaceOf(e);
        for (Curve2D& p : pieces) {
          OutCurve oc;
          oc.cutFace = named;
          oc.curve = std::move(p);
          curves.push_back(std::move(oc));
        }
      }
    }
  } else if (req.exact) {
    runExact(target, req, originOf, faceOriginOf, cutFaceOf, composed, parts, curves);
  } else {
    runDraft(target, req, originOf, faceOriginOf, cutFaceOf, curves);
  }
  hlrMs = elapsedMs(t1);

  if (req.hasClip) {
    std::vector<OutCurve> clipped;
    std::vector<Curve2D> pieces;
    for (const OutCurve& oc : curves) {
      pieces.clear();
      clipCurve(oc.curve, req.clip, pieces);
      for (Curve2D& p : pieces) {
        OutCurve c2;
        c2.visible = oc.visible;
        c2.cls = oc.cls;
        c2.index = oc.index;
        c2.face = oc.face;
        c2.cutFace = oc.cutFace;
        c2.curve = std::move(p);
        clipped.push_back(std::move(c2));
      }
    }
    curves = std::move(clipped);
  }

  std::string out = "{\"curves\":[";
  for (size_t i = 0; i < curves.size(); ++i) {
    const OutCurve& oc = curves[i];
    if (i > 0) out.push_back(',');
    out += "{\"role\":";
    out += oc.visible ? "\"visible\"" : "\"hidden\"";
    out += ",\"edge\":\"";
    out += edgeClassName(oc.cls);
    out += "\",\"index\":" + std::to_string(oc.index) + ",\"face\":" + std::to_string(oc.face) +
           ",\"cutFace\":" + std::to_string(oc.cutFace) + ",\"curve\":";
    writeCurve(out, oc.curve);
    out.push_back('}');
  }
  out += "],\"sectionFaces\":[";
  for (size_t i = 0; i < sectionFaces.size(); ++i) {
    if (i > 0) out.push_back(',');
    out += "{\"segment\":" + std::to_string(sectionFaces[i].segment);
    if (composed != nullptr) out += ",\"part\":" + std::to_string(sectionFaces[i].part);
    out += ",\"loops\":[";
    const auto& loops = sectionFaces[i].loops;
    for (size_t l = 0; l < loops.size(); ++l) {
      if (l > 0) out.push_back(',');
      out.push_back('[');
      for (size_t k = 0; k < loops[l].size(); ++k) {
        if (k > 0) out.push_back(',');
        writeCurve(out, loops[l][k]);
      }
      out.push_back(']');
    }
    out += "]}";
  }
  out += "],\"stats\":{\"hlrMs\":" + jsonNumber(hlrMs) + ",\"cutMs\":" + jsonNumber(cutMs) +
         ",\"edges\":" + std::to_string(edges) + ",\"faces\":" + std::to_string(faces) + "}}";
  return out;
}
