using System;
using System.Collections.Generic;
using FigmaBridge.IR;
using UnityEngine;
using UnityEngine.UIElements;

namespace FigmaBridge.UI
{
    /// <summary>
    /// State-preserving hot reload: synchronizes an existing VisualElement
    /// tree in place against a freshly received IR tree, matching nodes by
    /// id (stored in VisualElement.userData / name). Matched elements are
    /// never destroyed — only their style/layout is updated — so that
    /// runtime-registered callbacks, focus, TextField edits, ScrollView
    /// offsets, and Foldout expansion state all survive a live edit from
    /// the Figma plugin.
    /// </summary>
    public static class HotReloadDiffer
    {
        /// <summary>
        /// Synchronizes <paramref name="container"/>'s children to match
        /// <paramref name="newRoot"/>. If the container is currently empty
        /// (first sync), this performs a full Build(). Otherwise, existing
        /// elements are matched by id and updated/reordered in place; only
        /// truly new or removed nodes cause Build()/RemoveFromHierarchy().
        /// </summary>
        public static void Sync(IRNode newRoot, VisualElement container, BuildContext ctx)
        {
            if (container == null)
            {
                Debug.LogError("[FigmaBridge] HotReloadDiffer.Sync called with a null container");
                return;
            }

            if (newRoot == null)
            {
                Debug.LogWarning("[FigmaBridge] HotReloadDiffer.Sync called with a null IR root; clearing container");
                container.Clear();
                return;
            }

            ctx = ctx ?? new BuildContext();

            // Capture transient UI state before any mutation.
            string focusedId = CaptureFocusedElementId(container);
            var textFieldValues = new Dictionary<string, string>();
            var scrollOffsets = new Dictionary<string, Vector2>();
            var foldoutStates = new Dictionary<string, bool>();
            CaptureTransientState(container, textFieldValues, scrollOffsets, foldoutStates);

            if (container.childCount == 0)
            {
                VisualElement built = IRToUIElementsParser.Build(newRoot, ctx);
                // Splice the built root's own children into the container
                // (the container itself represents the mount point, and the
                // root node becomes its sole managed child) unless the
                // container IS meant to directly host the root element.
                container.Add(built);
            }
            else
            {
                // The container's first child represents the previous root;
                // reconcile it against newRoot.
                VisualElement existingRootElement = container.childCount > 0 ? container[0] : null;
                SyncNode(newRoot, existingRootElement, container, 0, ctx);
            }

            RestoreTransientState(container, textFieldValues, scrollOffsets, foldoutStates);
            RestoreFocus(container, focusedId);
        }

        // ------------------------------------------------------------
        // Core recursive reconciliation
        // ------------------------------------------------------------

        private static void SyncNode(IRNode node, VisualElement existing, VisualElement parent, int desiredIndex, BuildContext ctx)
        {
            if (existing == null || !(existing.userData is string existingId) || existingId != node.id)
            {
                // No matching element in place at this position: try to find
                // it elsewhere in the parent (it may have moved), otherwise
                // build fresh.
                VisualElement foundElsewhere = FindChildById(parent, node.id);
                if (foundElsewhere != null)
                {
                    int currentIndex = parent.IndexOf(foundElsewhere);
                    if (currentIndex != desiredIndex)
                    {
                        parent.Remove(foundElsewhere);
                        parent.Insert(Mathf.Clamp(desiredIndex, 0, parent.childCount), foundElsewhere);
                    }
                    UpdateMatchedElement(node, foundElsewhere, ctx);
                    return;
                }

                VisualElement built = IRToUIElementsParser.Build(node, ctx);
                int insertIndex = Mathf.Clamp(desiredIndex, 0, parent.childCount);
                parent.Insert(insertIndex, built);
                return;
            }

            UpdateMatchedElement(node, existing, ctx);
        }

        private static void UpdateMatchedElement(IRNode node, VisualElement element, BuildContext ctx)
        {
            // Update style/layout in place without destroying the element.
            IRToUIElementsParser.ApplyStyleAndLayout(element, node, ctx);

            if (node.type == IRNodeType.Text && element is Label label)
            {
                ApplyTextInPlace(label, node);
            }

            // Reconcile children: containers only (leaf types like TEXT,
            // VECTOR, IMAGE, RECTANGLE do not carry structural children in
            // practice, but we still handle it generically and safely).
            SyncChildren(node, element, ctx);
        }

        private static void ApplyTextInPlace(Label label, IRNode node)
        {
            // Route back through the parser's text application by invoking
            // Build()'s underlying logic indirectly: simplest safe approach
            // is to reuse the public style/layout entry point plus a minimal
            // direct text refresh, since IRToUIElementsParser's text mapping
            // is private. We replicate only the character content + case
            // transform refresh here; full style aspects (font, size, color)
            // are re-applied by rebuilding a throwaway element's style is
            // unnecessary because ApplyStyleAndLayout already updated common
            // style. For text-specific fields we rebuild via Build() only
            // when the node actually is a text leaf with no children, which
            // is cheap (single Label) and guarantees full fidelity.
            IRNode singleTextNode = node;
            VisualElement rebuilt = IRToUIElementsParser.Build(singleTextNode, new BuildContext());
            if (rebuilt is Label freshLabel)
            {
                label.text = freshLabel.text;
                label.style.fontSize = freshLabel.style.fontSize;
                label.style.unityFontStyleAndWeight = freshLabel.style.unityFontStyleAndWeight;
                label.style.unityFontDefinition = freshLabel.style.unityFontDefinition;
                label.style.letterSpacing = freshLabel.style.letterSpacing;
                label.style.unityTextAlign = freshLabel.style.unityTextAlign;
                label.style.overflow = freshLabel.style.overflow;
                label.style.textOverflow = freshLabel.style.textOverflow;
                label.style.whiteSpace = freshLabel.style.whiteSpace;
                label.style.color = freshLabel.style.color;
                label.style.paddingTop = freshLabel.style.paddingTop;
                label.style.paddingBottom = freshLabel.style.paddingBottom;
            }
        }

        private static void SyncChildren(IRNode node, VisualElement element, BuildContext ctx)
        {
            List<IRNode> newChildren = node.children ?? new List<IRNode>();
            BuildContext childCtx = ctx.Child(node.layout != null ? node.layout.mode : IRLayoutMode.None);

            // Snapshot existing children by id before mutating.
            var existingById = new Dictionary<string, VisualElement>(StringComparer.Ordinal);
            foreach (VisualElement child in element.Children())
            {
                if (child.userData is string id)
                {
                    existingById[id] = child;
                }
            }

            var desiredIds = new HashSet<string>(StringComparer.Ordinal);
            foreach (IRNode c in newChildren)
            {
                desiredIds.Add(c.id);
            }

            // Remove children that no longer exist in the new tree.
            foreach (var kvp in existingById)
            {
                if (!desiredIds.Contains(kvp.Key))
                {
                    kvp.Value.RemoveFromHierarchy();
                }
            }

            // Walk the desired order, matching/moving/creating as needed.
            var childElements = new List<VisualElement>(newChildren.Count);
            for (int i = 0; i < newChildren.Count; i++)
            {
                IRNode childNode = newChildren[i];
                VisualElement current = i < element.childCount ? element[i] : null;
                bool alreadyMatched = current != null && current.userData is string cid && cid == childNode.id;

                if (alreadyMatched)
                {
                    UpdateMatchedElement(childNode, current, childCtx);
                    childElements.Add(current);
                    continue;
                }

                if (existingById.TryGetValue(childNode.id, out VisualElement matchedElsewhere))
                {
                    int currentIndex = element.IndexOf(matchedElsewhere);
                    if (currentIndex != i)
                    {
                        element.Remove(matchedElsewhere);
                        element.Insert(Mathf.Clamp(i, 0, element.childCount), matchedElsewhere);
                    }
                    UpdateMatchedElement(childNode, matchedElsewhere, childCtx);
                    childElements.Add(matchedElsewhere);
                    continue;
                }

                VisualElement built = IRToUIElementsParser.Build(childNode, childCtx);
                int insertIndex = Mathf.Clamp(i, 0, element.childCount);
                element.Insert(insertIndex, built);
                childElements.Add(built);
            }

            // Gaps are margins on the children, so they depend on each
            // child's final index and on the parent's current spacing.
            IRToUIElementsParser.ApplyItemSpacing(childElements, node.layout);
        }

        private static VisualElement FindChildById(VisualElement parent, string id)
        {
            foreach (VisualElement child in parent.Children())
            {
                if (child.userData is string cid && cid == id)
                {
                    return child;
                }
            }
            return null;
        }

        // ------------------------------------------------------------
        // Transient state capture / restore
        // ------------------------------------------------------------

        private static string CaptureFocusedElementId(VisualElement container)
        {
            IPanel ipanel = container.panel;
            if (ipanel == null || ipanel.focusController == null)
            {
                return null;
            }

            Focusable focused = ipanel.focusController.focusedElement;
            if (focused is VisualElement ve && ve.userData is string id)
            {
                return id;
            }

            return null;
        }

        private static void RestoreFocus(VisualElement container, string focusedId)
        {
            if (string.IsNullOrEmpty(focusedId))
            {
                return;
            }

            VisualElement match = FindByIdRecursive(container, focusedId);
            if (match != null)
            {
                match.Focus();
            }
        }

        private static void CaptureTransientState(
            VisualElement root,
            Dictionary<string, string> textFieldValues,
            Dictionary<string, Vector2> scrollOffsets,
            Dictionary<string, bool> foldoutStates)
        {
            WalkAll(root, ve =>
            {
                if (!(ve.userData is string id))
                {
                    return;
                }

                if (ve is TextField tf)
                {
                    textFieldValues[id] = tf.value;
                }
                else if (ve is ScrollView sv)
                {
                    scrollOffsets[id] = sv.scrollOffset;
                }
                else if (ve is Foldout fo)
                {
                    foldoutStates[id] = fo.value;
                }
            });
        }

        private static void RestoreTransientState(
            VisualElement root,
            Dictionary<string, string> textFieldValues,
            Dictionary<string, Vector2> scrollOffsets,
            Dictionary<string, bool> foldoutStates)
        {
            WalkAll(root, ve =>
            {
                if (!(ve.userData is string id))
                {
                    return;
                }

                if (ve is TextField tf && textFieldValues.TryGetValue(id, out string savedValue))
                {
                    tf.SetValueWithoutNotify(savedValue);
                }
                else if (ve is ScrollView sv && scrollOffsets.TryGetValue(id, out Vector2 savedOffset))
                {
                    sv.scrollOffset = savedOffset;
                }
                else if (ve is Foldout fo && foldoutStates.TryGetValue(id, out bool savedExpanded))
                {
                    fo.SetValueWithoutNotify(savedExpanded);
                }
            });
        }

        private static void WalkAll(VisualElement root, Action<VisualElement> visit)
        {
            visit(root);
            foreach (VisualElement child in root.Children())
            {
                WalkAll(child, visit);
            }
        }

        private static VisualElement FindByIdRecursive(VisualElement root, string id)
        {
            if (root.userData is string rid && rid == id)
            {
                return root;
            }

            foreach (VisualElement child in root.Children())
            {
                VisualElement found = FindByIdRecursive(child, id);
                if (found != null)
                {
                    return found;
                }
            }

            return null;
        }
    }
}
