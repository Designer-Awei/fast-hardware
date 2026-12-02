/**
 * Fast Hardware - 画布管理脚本
 * 处理画布渲染、缩放、平移等功能
 */

class CanvasManager {
    /**
     * @param {{ canvasElement?: HTMLElement | string, isReadOnlyPreview?: boolean } | undefined} options
     */
    constructor(options) {
        /** @type {{ canvasElement?: HTMLElement | string, isReadOnlyPreview?: boolean }} */
        this.previewOptions = options && typeof options === 'object' ? options : {};
        this.isReadOnlyPreview = Boolean(this.previewOptions.isReadOnlyPreview);
        this.canvas = null;
        this.ctx = null;
        this.scale = 1;
        this.offsetX = 50; // 默认画布偏移，左下角
        this.offsetY = 550; // 默认画布偏移，会在init中根据实际画布高度调整
        this.isDragging = false;
        this.lastMouseX = 0;
        this.lastMouseY = 0;

        // 存储画布上的元件实例
        this.components = [];

        // 选中状态管理
        this.selectedComponents = []; // 当前选中的元件数组（支持多选）
        this.isDraggingComponents = false; // 是否正在拖动元件
        this.dragStartPos = null; // 拖动开始时的鼠标位置
        this.componentsDragStartPos = null; // 拖动开始时各元件的位置
        this.componentOverlapGap = 12; // 元件主体间最小防重叠净距（世界坐标，覆盖外突引脚）
        this.isOverlapBlocked = false; // 拖拽期间是否触发了防重叠碰壁反馈

        // 连线系统相关属性
        this.pinInteraction = {
            activePin: null,        // 当前激活的引脚 {componentId, pinName, position, side}
            hoveredPin: null,       // 当前悬停的引脚
            connectionMode: false,  // 是否处于连线模式
            tempConnection: null,   // 临时连线路径
            connectorSize: 16,      // 连接器圆圈大小
            snapDistance: 15,       // 吸附距离（调小为15像素）
            connectionEditMode: false, // 是否处于连线编辑模式
            editingConnection: null,   // 正在编辑的连线
            editingEnd: null          // 编辑的端点 ('source' 或 'target')
        };

        // 连线管理
        this.connections = []; // 存储所有连线
        this.selectedConnection = null; // 当前选中的连线
        this.hoveredConnection = null; // 当前悬停的连线
        this._isBatchLoadingConnections = false; // 项目批量加载期间延迟全量重排
        /** @type {string} */
        this.currentCodePath = '';
        /** @type {string} */
        this.lastSavedCodeContent = '';
        /** @type {null|{ patchText: string, rows: Array<any>, reviewedCode: string }} */
        this.firmwarePatchReviewState = null;

        // 撤回功能
        this.undoStack = []; // 撤回操作栈
        this.redoStack = []; // 重做操作栈
        this.maxUndoSteps = 50; // 最大撤回步数

        // 间距管理
        this.wireSpacingManager = new WireSpacingManager();

        if (this.isReadOnlyPreview) {
            this.markProjectAsModified = () => {};
        }
        this.init();
    }

    /**
     * 销毁只读预览实例（移除监听并清空画布），供集市详情模态关闭时调用。
     * @returns {void}
     */
    destroyReadOnlyPreview() {
        if (!this.isReadOnlyPreview) {
            return;
        }
        const list = this._readOnlyPreviewCleanups;
        if (Array.isArray(list)) {
            list.forEach((fn) => {
                try {
                    fn();
                } catch {
                    /* ignore */
                }
            });
        }
        this._readOnlyPreviewCleanups = null;
        this.components = [];
        this.connections = [];
        this.wireSpacingManager?.sideWires?.clear?.();
        this.wireSpacingManager?.wireRegistry?.clear?.();
        if (this.ctx && this.canvas) {
            try {
                this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
            } catch {
                /* ignore */
            }
        }
        this.canvas = null;
        this.ctx = null;
    }

    /**
     * 标记项目为已修改
     */
    markProjectAsModified() {
        if (window.app && window.app.projectTabsManager) {
            const activeProject = window.app.projectTabsManager.getActiveProject();
            if (activeProject) {
                window.app.projectTabsManager.markProjectAsModified(activeProject.id);
            }
        }
        if (window.app) {
            window.app.isProjectModified = true;
        }
    }

    /**
     * 计算元件的安全区（基础安全区 + 扩展安全区）
     * @param {Object} component - 元件对象
     * @returns {Object} 安全区信息
     */
    calculateSafeZone(component) {
        const { position, rotation } = component;
        const data = component.data || component;
        const width = data.dimensions?.width || 80;
        const height = data.dimensions?.height || 60;
        const halfWidth = width / 2;
        const halfHeight = height / 2;

        // 计算未旋转状态下的基础安全区 (10px扩展)
        const basicSafeZone = {
            x: position.x - halfWidth - 10,
            y: position.y - halfHeight - 10,
            width: width + 20,
            height: height + 20
        };

        // 计算四个角点
        const corners = [
            { x: basicSafeZone.x, y: basicSafeZone.y }, // 左上
            { x: basicSafeZone.x + basicSafeZone.width, y: basicSafeZone.y }, // 右上
            { x: basicSafeZone.x, y: basicSafeZone.y + basicSafeZone.height }, // 左下
            { x: basicSafeZone.x + basicSafeZone.width, y: basicSafeZone.y + basicSafeZone.height } // 右下
        ];

        // 对角点进行旋转变换
        const rotatedCorners = corners.map(corner => this.rotatePoint(corner, position, rotation));

        return {
            basic: basicSafeZone,
            corners: rotatedCorners,
            componentRect: {
                x: position.x - halfWidth,
                y: position.y - halfHeight,
                width: width,
                height: height
            }
        };
    }

    /**
     * 显示元件的四个安全区角点坐标
     * @param {Object} component - 元件对象
     */
    showSafeZoneCoordinates(component) {
        const safeZone = this.calculateSafeZone(component);

        // 整合为一个日志输出完整安全区坐标数组
        const coordinates = {
            左上角: { x: safeZone.corners[0].x.toFixed(1), y: safeZone.corners[0].y.toFixed(1) },
            右上角: { x: safeZone.corners[1].x.toFixed(1), y: safeZone.corners[1].y.toFixed(1) },
            左下角: { x: safeZone.corners[2].x.toFixed(1), y: safeZone.corners[2].y.toFixed(1) },
            右下角: { x: safeZone.corners[3].x.toFixed(1), y: safeZone.corners[3].y.toFixed(1) }
        };

        console.log(`元件 "${component.data?.name || component.name}" 的安全区坐标:`, coordinates);

        // 显示元件各边的连线情况
        this.showComponentWireInfo(component);

        // 可视化显示安全区（可选，用于调试）
        if (this.debugMode) {
            this.drawSafeZone(safeZone);
        }
    }

    /**
     * 显示元件各边的连线情况
     * @param {Object} component - 元件对象
     */
    showComponentWireInfo(component) {
        const componentId = component.id;
        const wireInfo = {};

        // 统计每个边的连线
        ['side1', 'side2', 'side3', 'side4'].forEach(side => {
            const sideKey = `${componentId}-${side}`;
            const sideWires = this.wireSpacingManager.sideWires.get(sideKey) || [];

            if (sideWires.length > 0) {
                // 获取每个连线的引脚名称
                const pinNames = sideWires.map(wireId => {
                    const wire = this.wireSpacingManager.wireRegistry.get(wireId);
                    if (wire) {
                        // 找到连接到这个边的引脚
                        if (wire.source.componentId === componentId && wire.source.side === side) {
                            return wire.source.pinName || '未知';
                        }
                        if (wire.target.componentId === componentId && wire.target.side === side) {
                            return wire.target.pinName || '未知';
                        }
                    }
                    return '未知';
                });

                wireInfo[side] = pinNames;
            }
        });

        console.log(`元件 "${component.data?.name || component.name}" 的连线情况:`, wireInfo);
    }

    /**
     * 绘制安全区（调试用）
     * @param {Object} safeZone - 安全区信息
     */
    drawSafeZone(safeZone) {
        if (!this.ctx) return;

        this.ctx.save();
        this.ctx.strokeStyle = '#ff6b6b';
        this.ctx.lineWidth = 1;
        this.ctx.setLineDash([5, 5]);

        // 绘制安全区矩形
        this.ctx.strokeRect(
            safeZone.basic.x * this.scale + this.offsetX,
            safeZone.basic.y * this.scale + this.offsetY,
            safeZone.basic.width * this.scale,
            safeZone.basic.height * this.scale
        );

        // 绘制四个角点
        this.ctx.fillStyle = '#ff6b6b';
        safeZone.corners.forEach(corner => {
            const screenX = corner.x * this.scale + this.offsetX;
            const screenY = corner.y * this.scale + this.offsetY;
            this.ctx.beginPath();
            this.ctx.arc(screenX, screenY, 3, 0, Math.PI * 2);
            this.ctx.fill();
        });

        this.ctx.restore();
    }

    /**
     * 将旋转角度映射为方向标识符
     * @param {number} rotation - 旋转角度（度）
     * @returns {string} 方向标识符
     */
    getDirectionFromRotation(rotation) {
        // 标准化角度到0-360范围
        const normalizedRotation = ((rotation % 360) + 360) % 360;

        switch (normalizedRotation) {
            case 0:
                return 'up';
            case 90:
                return 'right';  // 逆时针90°从up变为right
            case 180:
                return 'down';  // 逆时针180°从up变为down
            case 270:
                return 'left';  // 逆时针270°从up变为left
            default:
                console.warn(`未知的旋转角度: ${rotation}°, 默认为 'up'`);
                return 'up';
        }
    }

    /**
     * 将方向标识符映射为旋转角度
     * @param {string} direction - 方向标识符
     * @returns {number} 旋转角度（度）
     */
    getRotationFromDirection(direction) {
        switch (direction) {
            case 'up':
                return 0;
            case 'right':
                return 90;   // right对应90°
            case 'down':
                return 180;  // down对应180°
            case 'left':
                return 270;  // left对应270°
            default:
                console.warn(`未知的方向标识符: ${direction}, 默认为 0°`);
                return 0;
        }
    }

    /**
     * 初始化画布管理器
     */
    init() {
        let el = this.previewOptions.canvasElement;
        if (typeof el === 'string') {
            el = document.getElementById(el);
        }
        this.canvas = el || document.getElementById('main-canvas');
        if (!this.canvas) {
            console.warn('未找到画布元素');
            return;
        }

        this.ctx = this.canvas.getContext('2d');

        const bootDelay = this.isReadOnlyPreview ? 0 : 100;
        // 延迟初始化，确保容器完全渲染（主画布）；预览实例立即初始化
        setTimeout(() => {
            this.resizeCanvas();
            this.resetView(); // 设置初始视图（内部会调用draw()）
            if (this.isReadOnlyPreview) {
                this.bindReadOnlyPreviewEvents();
            } else {
                this.bindEvents();
            }

            // 确保画布内容可见（额外保险）
            requestAnimationFrame(() => {
                this.draw();
                console.debug(this.isReadOnlyPreview ? '🎨 集市预览画布初始化完成' : '🎨 画布初始化完成');
            });
        }, bootDelay);
    }

    /**
     * 调整画布大小
     */
    resizeCanvas() {
        if (!this.canvas || !this.ctx) {
            return;
        }
        const container = this.canvas.parentElement;
        if (container) {
            const rect = container.getBoundingClientRect();
            this.canvas.width = rect.width;
            this.canvas.height = rect.height;
            
            // 画布尺寸变化后需要重新绘制
            this.draw();
        }
    }

    /**
     * 保存当前画布状态到撤回栈
     */
    saveState() {
        const state = {
            components: JSON.parse(JSON.stringify(this.components)),
            connections: JSON.parse(JSON.stringify(this.connections)),
            selectedComponents: this.selectedComponents.map(c => c.id),
            selectedConnection: this.selectedConnection ? this.selectedConnection.id : null
        };

        // 添加到撤回栈
        this.undoStack.push(state);

        // 限制撤回栈大小
        if (this.undoStack.length > this.maxUndoSteps) {
            this.undoStack.shift();
        }

        // 清空重做栈
        this.redoStack = [];

        console.log('状态已保存到撤回栈，当前栈大小:', this.undoStack.length, '元件数量:', this.components.length);
    }

    /**
     * 执行撤回操作
     */
    undo() {
        if (this.undoStack.length === 0) {
            console.log('没有可撤回的操作');
            return false;
        }

        console.log('执行撤回:', {
            undoStackLength: this.undoStack.length,
            redoStackLength: this.redoStack.length
        });

        // 保存当前状态到重做栈
        const currentState = {
            components: JSON.parse(JSON.stringify(this.components)),
            connections: JSON.parse(JSON.stringify(this.connections)),
            selectedComponents: this.selectedComponents.map(c => c.id),
            selectedConnection: this.selectedConnection ? this.selectedConnection.id : null
        };
        this.redoStack.push(currentState);

        // 恢复到上一个状态
        const previousState = this.undoStack.pop();
        this.restoreState(previousState);

        console.log('撤回操作执行完成:', {
            undoStackLength: this.undoStack.length,
            redoStackLength: this.redoStack.length
        });
        return true;
    }

    /**
     * 执行重做操作
     */
    redo() {
        if (this.redoStack.length === 0) {
            console.log('没有可重做的操作');
            return false;
        }

        console.log('执行重做:', {
            undoStackLength: this.undoStack.length,
            redoStackLength: this.redoStack.length
        });

        // 保存当前状态到撤回栈
        const currentState = {
            components: JSON.parse(JSON.stringify(this.components)),
            connections: JSON.parse(JSON.stringify(this.connections)),
            selectedComponents: this.selectedComponents.map(c => c.id),
            selectedConnection: this.selectedConnection ? this.selectedConnection.id : null
        };
        this.undoStack.push(currentState);

        // 恢复到下一个状态
        const nextState = this.redoStack.pop();
        this.restoreState(nextState);

        console.log('重做操作执行完成:', {
            undoStackLength: this.undoStack.length,
            redoStackLength: this.redoStack.length
        });
        return true;
    }

    /**
     * 从状态对象恢复画布状态
     * @param {Object} state - 状态对象
     */
    restoreState(state) {
        // 恢复元件
        this.components = JSON.parse(JSON.stringify(state.components));

        // 恢复连线
        this.connections = JSON.parse(JSON.stringify(state.connections));

        // 恢复选中状态
        this.selectedComponents = state.selectedComponents ?
            state.selectedComponents.map(id => this.components.find(c => c.id === id)).filter(Boolean) : [];
        this.selectedConnection = state.selectedConnection ?
            this.connections.find(c => c.id === state.selectedConnection) : null;
        this.hoveredConnection = null;
        this.updateCanvasWireStatusBar();

        this.rerouteAllConnections();

        // 重新绘制画布
        this.draw();

        console.log('画布状态已恢复');
    }

    /**
     * 绑定事件监听器
     */
    bindEvents() {
        // 鼠标事件
        this.canvas.addEventListener('mousedown', (e) => this.handleMouseDown(e));
        this.canvas.addEventListener('mousemove', (e) => this.handleMouseMove(e));
        this.canvas.addEventListener('mouseup', () => this.handleMouseUp());
        this.canvas.addEventListener('mouseleave', () => {
            if (this.hoveredConnection) {
                this.hoveredConnection = null;
                this.updateCanvasWireStatusBar();
                this.draw();
            }
        });
        this.canvas.addEventListener('wheel', (e) => this.handleWheel(e));

        // 工具栏按钮事件
        document.getElementById('reset-view')?.addEventListener('click', () => this.resetView());
        document.getElementById('firmware-code')?.addEventListener('click', () => this.openFirmwareCodeEditor());

        // 窗口大小改变
        window.addEventListener('resize', () => {
            this.resizeCanvas();
            // resizeCanvas内部已经调用了draw()，这里不需要重复调用
        });

        // 拖拽事件 - 接收来自悬浮面板的元件
        this.canvas.addEventListener('dragover', (e) => this.handleDragOver(e));
        this.canvas.addEventListener('drop', (e) => this.handleDrop(e));
        this.canvas.addEventListener('dragleave', (e) => this.handleDragLeave(e));

        // 键盘事件
        document.addEventListener('keydown', (e) => this.handleKeyDown(e));
    }

    /**
     * 集市详情模态内只读预览：仅平移与滚轮缩放，不编辑元件与连线。
     * @returns {void}
     */
    bindReadOnlyPreviewEvents() {
        /** @type {Array<() => void>} */
        this._readOnlyPreviewCleanups = [];
        /**
         * @param {EventTarget} target
         * @param {string} type
         * @param {EventListenerOrEventListenerObject} listener
         * @param {AddEventListenerOptions | boolean} [opts]
         */
        const on = (target, type, listener, opts) => {
            target.addEventListener(type, listener, opts);
            this._readOnlyPreviewCleanups.push(() => target.removeEventListener(type, listener, opts));
        };

        this._previewPanning = false;
        const onDown = (e) => {
            this._previewPanning = true;
            this.lastMouseX = e.clientX;
            this.lastMouseY = e.clientY;
            this.canvas.style.cursor = 'grabbing';
            e.preventDefault();
        };
        const onMove = (e) => {
            if (!this._previewPanning) {
                return;
            }
            this.offsetX += e.clientX - this.lastMouseX;
            this.offsetY += e.clientY - this.lastMouseY;
            this.lastMouseX = e.clientX;
            this.lastMouseY = e.clientY;
            this.draw();
            e.preventDefault();
        };
        const endPan = () => {
            this._previewPanning = false;
            if (this.canvas) {
                this.canvas.style.cursor = 'grab';
            }
        };

        on(this.canvas, 'mousedown', onDown);
        on(this.canvas, 'mousemove', onMove);
        on(window, 'mouseup', endPan);
        on(this.canvas, 'mouseleave', endPan);
        on(this.canvas, 'wheel', (e) => this.handleWheel(e), { passive: false });
    }

    /**
     * 处理鼠标按下事件
     * @param {MouseEvent} e - 鼠标事件
     */
    handleMouseDown(e) {
        const mousePos = this.getMousePosition(e);
        const worldPos = this.screenToWorld(mousePos);

        // 首先检查是否点击了引脚连接器
        if (this.pinInteraction.activePin) {
            // 如果有激活的引脚，进入连线模式
            this.pinInteraction.connectionMode = true;
            this.pinInteraction.tempConnection = {
                source: this.pinInteraction.activePin,
                currentPos: worldPos,
                path: [this.pinInteraction.activePin.position, worldPos]
            };
            this.canvas.style.cursor = 'crosshair';
            console.log('开始连线:', this.pinInteraction.activePin.pinName);
            e.preventDefault();
            this.draw();
            return;
        }

        // 首先检查是否点击了连线编辑符号
        const clickedEditHandle = this.getConnectionEditHandleAtPosition(worldPos);
        if (clickedEditHandle) {
            this.pinInteraction.editingEnd = clickedEditHandle.end;
            this.pinInteraction.connectionMode = true;

            // 创建临时连线用于编辑
            const connection = clickedEditHandle.connection;
            const fixedEnd = clickedEditHandle.end === 'source' ? connection.target : connection.source;
            const movingEnd = clickedEditHandle.end === 'source' ? connection.source : connection.target;

            this.pinInteraction.tempConnection = {
                source: movingEnd,
                currentPos: worldPos,
                path: [movingEnd.position, worldPos],
                isEditing: true,
                originalConnection: connection
            };

            this.canvas.style.cursor = 'crosshair';
            console.log(`开始编辑连线 ${clickedEditHandle.end} 端`);
            e.preventDefault();
            this.draw();
            return;
        }

        // 然后检查是否点击了连线（非编辑符号区域）- 仅在非shift多选模式下
        if (!e.shiftKey) {
            const clickedConnection = this.getConnectionAtPosition(worldPos);
            if (clickedConnection) {
                this.deselectComponent();
                this.selectConnection(clickedConnection);
                this.canvas.style.cursor = 'pointer';
                e.preventDefault();
                this.draw();
                return;
            }
        }

        // 检查是否点击了元件
        const clickedComponent = this.getComponentAtPosition(worldPos);

        if (clickedComponent) {
            // 点击元件时退出连线选中态，聚焦该元件关联连线
            this.deselectConnection();
            // 检查是否点击了引脚
            const clickedPin = this.detectPinAtPosition(mousePos);

            if (clickedPin) {
                // 点击了引脚 - 显示连接器并准备连线
                this.pinInteraction.activePin = clickedPin;
                this.selectComponent(clickedComponent); // 确保元件被选中
                this.canvas.style.cursor = 'pointer';
                console.log('激活引脚:', clickedPin.pinName);
                e.preventDefault();
                this.draw();
                return;
            }

            // 点击了元件主体 - 处理选中逻辑
            if (this.selectedComponents.includes(clickedComponent) && this.selectedComponents.length > 1) {
                // 点击已选中的元件（且当前有多选）：直接开始拖拽所有选中元件
                // 不改变选中状态
            } else if (this.selectedComponents.includes(clickedComponent) && this.selectedComponents.length === 1) {
                // 点击已选中的元件（单选状态）：重新选择，确保选中状态正确
                this.selectComponent(clickedComponent);
            } else {
                // 点击未选中的元件
                if (e.shiftKey) {
                    // Shift+点击：添加到多选
                    this.addToSelection(clickedComponent);
                } else {
                    // 普通点击：单选模式
                    this.selectComponent(clickedComponent);
                }
            }

            // 显示元件的四个安全区角点坐标（仅在单选时显示）
            if (this.selectedComponents.length === 1) {
                this.showSafeZoneCoordinates(clickedComponent);
            }

            // 准备拖动选中的元件
            this.isDraggingComponents = true;
            this.dragStartPos = mousePos;
            this.componentsDragStartPos = {};
            this.selectedComponents.forEach(component => {
                this.componentsDragStartPos[component.id] = { ...component.position };
            });
            this.canvas.style.cursor = 'grabbing';
            // 确保canvas获得焦点，保持键盘事件可用
            this.canvas.focus();

            // 保存拖拽前的状态，用于撤回
            this.saveState();
            e.preventDefault();
        } else {
            // 点击空白区域 - 取消选中并开始画布拖拽
            this.deselectComponent();
            this.deselectConnection();
            // 清除引脚激活状态
            this.pinInteraction.activePin = null;
            this.pinInteraction.connectionMode = false;
            this.pinInteraction.tempConnection = null;

            this.isDragging = true;
            this.lastMouseX = e.clientX;
            this.lastMouseY = e.clientY;
            this.canvas.style.cursor = 'grabbing';
        }

        this.draw();
    }

    /**
     * 处理鼠标移动事件
     * @param {MouseEvent} e - 鼠标事件
     */
    handleMouseMove(e) {
        // 更新鼠标坐标显示
        this.updateMouseCoordinates(e);

        const mousePos = this.getMousePosition(e);
        const worldPos = this.screenToWorld(mousePos);

        // 处理连线模式
        if (this.pinInteraction.connectionMode && this.pinInteraction.tempConnection) {
            // 更新临时连线路径
            this.pinInteraction.tempConnection.currentPos = worldPos;
            this.pinInteraction.tempConnection.path = [
                this.pinInteraction.tempConnection.source.position,
                worldPos
            ];

            // 检查是否悬停在目标引脚上
            this.pinInteraction.hoveredPin = this.detectSnapTarget(worldPos);

            this.draw();
            return;
        }

        if (this.isDraggingComponents && this.selectedComponents.length > 0 && this.dragStartPos) {
            // 拖动多个元件（启用防重叠贴边滑动与碰撞拦截）
            const deltaX = mousePos.x - this.dragStartPos.x;
            const deltaY = mousePos.y - this.dragStartPos.y;

            // 转换为世界坐标的目标移动距离
            const worldDeltaX = deltaX / this.scale;
            const worldDeltaY = deltaY / this.scale;

            const resolved = this.resolveDragDeltaWithoutOverlap(
                this.selectedComponents,
                this.componentsDragStartPos,
                worldDeltaX,
                worldDeltaY
            );
            this.isOverlapBlocked = Boolean(resolved.blocked);

            // 更新所有选中的元件位置
            this.selectedComponents.forEach(component => {
                const originalPos = this.componentsDragStartPos[component.id];
                if (originalPos) {
                    component.position.x = originalPos.x + resolved.dx;
                    component.position.y = originalPos.y + resolved.dy;

                    // 实时更新相关连线路径
                    this.updateConnectionsForComponent(component.id);
                }
            });

            this.draw();
        } else if (this.isDragging) {
            // 拖拽画布
            const deltaX = e.clientX - this.lastMouseX;
            const deltaY = e.clientY - this.lastMouseY;

            this.offsetX += deltaX;
            this.offsetY += deltaY;

            this.lastMouseX = e.clientX;
            this.lastMouseY = e.clientY;

            this.draw();
        } else {
            // 检查鼠标悬停状态
            const hoveredComponent = this.getComponentAtPosition(worldPos);
            const prevHoveredConnection = this.hoveredConnection;
            let nextHoveredConnection = null;

            if (this.selectedComponents.length > 0) {
                // 如果有选中元件，检查是否悬停在引脚上
                const hoveredPin = this.detectPinAtPosition(mousePos);
                if (hoveredPin) {
                    this.canvas.style.cursor = 'pointer';
                    // 如果之前没有悬停的引脚，更新状态
                    if (!this.pinInteraction.activePin ||
                        this.pinInteraction.activePin.pinName !== hoveredPin.pinName) {
                        this.pinInteraction.activePin = hoveredPin;
                        this.draw(); // 重新绘制以显示连接器
                    }
                } else if (hoveredComponent && !this.selectedComponents.includes(hoveredComponent)) {
                    this.canvas.style.cursor = 'pointer';
                    // 清除引脚激活状态
                    if (this.pinInteraction.activePin) {
                        this.pinInteraction.activePin = null;
                        this.draw();
                    }
                } else if (hoveredComponent && this.selectedComponents.includes(hoveredComponent)) {
                    this.canvas.style.cursor = 'pointer';
                } else {
                    nextHoveredConnection = this.getConnectionAtPosition(worldPos);
                    this.canvas.style.cursor = nextHoveredConnection ? 'pointer' : 'grab';
                    // 清除引脚激活状态
                    if (this.pinInteraction.activePin) {
                        this.pinInteraction.activePin = null;
                        this.draw();
                    }
                }
            } else {
                if (hoveredComponent) {
                    this.canvas.style.cursor = 'pointer';
                } else {
                    nextHoveredConnection = this.getConnectionAtPosition(worldPos);
                    this.canvas.style.cursor = nextHoveredConnection ? 'pointer' : 'grab';
                }
                // 清除引脚激活状态
                if (this.pinInteraction.activePin) {
                    this.pinInteraction.activePin = null;
                    this.draw();
                }
            }

            if (nextHoveredConnection !== prevHoveredConnection) {
                this.hoveredConnection = nextHoveredConnection;
                this.updateCanvasWireStatusBar();
                this.draw();
            }
        }
    }

    /**
     * 检测鼠标位置附近的吸附目标引脚
     * @param {Object} worldPos - 世界坐标位置
     * @returns {Object|null} 目标引脚信息或null
     */
    detectSnapTarget(worldPos) {
        // 遍历所有元件（除了源元件）
        for (const component of this.components) {
            if (component.id === this.pinInteraction.activePin?.componentId) {
                continue; // 跳过源元件
            }

            const { data, position, rotation } = component;
            const { x: compX, y: compY } = position;

            // 计算元件边界
            const width = data.dimensions?.width || 80;
            const height = data.dimensions?.height || 60;

            const componentRect = {
                x: compX - width / 2,
                y: compY - height / 2,
                width: width,
                height: height
            };

            // 获取所有引脚位置（未旋转状态下的位置）
            const pinCalculator = new CanvasPinPositionCalculator(componentRect);
            const allPins = pinCalculator.calculateAllPositions(data.pins);

            // 检测鼠标是否在某个引脚附近
            for (const pin of allPins) {
                // 对引脚位置进行旋转变换
                const rotatedPosition = this.rotatePoint(pin.position, { x: compX, y: compY }, rotation);

                const distance = Math.sqrt(
                    Math.pow(worldPos.x - rotatedPosition.x, 2) +
                    Math.pow(worldPos.y - rotatedPosition.y, 2)
                );

                // 如果鼠标在引脚吸附距离范围内
                if (distance <= this.pinInteraction.snapDistance) {
                    // 生成唯一的引脚ID：边名-序号
                    const pinId = `${pin.side}-${pin.order}`;

                    return {
                        componentId: component.id,
                        component: component,
                        pinId: pinId,              // 新增：唯一的引脚标识
                        pinName: pin.pinName,      // 保留：引脚名称（用于显示）
                        position: rotatedPosition, // 返回旋转后的实际位置
                        side: pin.side,
                        order: pin.order,          // 新增：引脚序号
                        type: pin.type
                    };
                }
            }
        }

        return null;
    }

    /**
     * 处理鼠标释放事件
     */
    handleMouseUp() {
        // 处理连线完成
        if (this.pinInteraction.connectionMode && this.pinInteraction.tempConnection) {
            const tempConnection = this.pinInteraction.tempConnection;

            if (this.pinInteraction.hoveredPin) {
                // 成功连接到目标引脚
                if (tempConnection.isEditing) {
                    // 这是连线编辑模式，更新现有连线
                    this.updateConnectionEnd(
                        tempConnection.originalConnection,
                        this.pinInteraction.editingEnd,
                        this.pinInteraction.hoveredPin
                    );
                    console.log(`连线编辑完成: ${this.pinInteraction.editingEnd} 端连接到 ${this.pinInteraction.hoveredPin.pinName}`);
                } else {
                    // 这是新建连线模式
                    this.createConnection(
                        tempConnection.source,
                        this.pinInteraction.hoveredPin
                    );
                    console.log(`连线完成: ${tempConnection.source.pinName} -> ${this.pinInteraction.hoveredPin.pinName}`);
                }
            } else {
                // 未连接到目标，取消连线
                console.log('连线取消');
            }

            // 清理连线状态
            this.pinInteraction.connectionMode = false;
            this.pinInteraction.tempConnection = null;
            this.pinInteraction.hoveredPin = null;
            this.pinInteraction.editingEnd = null;
            this.canvas.style.cursor = 'pointer';
            this.draw();
            return;
        }

        if (this.isDraggingComponents) {
            const dragStartSnapshot = this.componentsDragStartPos;

            // 结束元件拖动
            this.isDraggingComponents = false;
            this.dragStartPos = null;
            this.componentsDragStartPos = null;
            this.isOverlapBlocked = false;
            this.canvas.style.cursor = 'pointer';

            // 兜底防重叠校验：若因历史重叠等异常导致松手时仍重叠，则回退至拖拽前位置或最近空位
            if (this.selectedComponents.length > 0) {
                const stillColliding = this.doesGroupOverlapOthers(
                    this.selectedComponents,
                    (comp) => comp.position
                );
                if (stillColliding) {
                    if (this.selectedComponents.length === 1) {
                        const comp = this.selectedComponents[0];
                        const freePos = this.findNearestFreePosition(
                            comp.data,
                            comp.position.x,
                            comp.position.y,
                            comp.rotation || 0,
                            new Set([comp.id])
                        );
                        comp.position.x = freePos.x;
                        comp.position.y = freePos.y;
                    } else if (dragStartSnapshot) {
                        this.selectedComponents.forEach((comp) => {
                            const orig = dragStartSnapshot[comp.id];
                            if (orig) {
                                comp.position.x = orig.x;
                                comp.position.y = orig.y;
                            }
                        });
                    }
                    this.showSaveNotification('元件不能重叠，已自动调整至不重叠位置');
                }
            }

            // 确保canvas获得焦点，保持键盘事件可用
            this.canvas.focus();

            // 拖拽结束后触发全局正交分轨避障重排，确保元件移动后走线无遮挡、无重合
            this.rerouteAllConnections();
            this.draw();
        } else if (this.isDragging) {
            // 结束画布拖拽
            this.isDragging = false;
            this.canvas.style.cursor = 'grab';
        }
    }

    /**
     * 获取鼠标位置
     * @param {MouseEvent} e - 鼠标事件
     * @returns {Object} 鼠标位置 {x, y}
     */
    getMousePosition(e) {
        const rect = this.canvas.getBoundingClientRect();
        return {
            x: e.clientX - rect.left,
            y: e.clientY - rect.top
        };
    }

    /**
     * 屏幕坐标转换为世界坐标
     * @param {Object} screenPos - 屏幕坐标 {x, y}
     * @returns {Object} 世界坐标 {x, y}
     */
    screenToWorld(screenPos) {
        return {
            x: (screenPos.x - this.offsetX) / this.scale,
            y: (screenPos.y - this.offsetY) / this.scale
        };
    }

    /**
     * 获取指定位置的元件
     * @param {Object} worldPos - 世界坐标 {x, y}
     * @returns {Object|null} 元件实例或null
     */
    getComponentAtPosition(worldPos) {
        // 从后往前遍历，确保后添加的元件优先被选中
        for (let i = this.components.length - 1; i >= 0; i--) {
            const component = this.components[i];
            if (this.isPointInComponent(worldPos, component)) {
                return component;
            }
        }
        return null;
    }

    /**
     * 检查点是否在元件内
     * @param {Object} point - 世界坐标点 {x, y}
     * @param {Object} component - 元件实例
     * @returns {boolean} 是否在元件内
     */
    isPointInComponent(point, component) {
        const { data, position, rotation = 0 } = component;
        const width = data.dimensions?.width || 80;
        const height = data.dimensions?.height || 60;

        // 如果元件没有旋转，使用简单的边界框检测
        if (rotation === 0) {
            const left = position.x - width / 2;
            const right = position.x + width / 2;
            const top = position.y - height / 2;
            const bottom = position.y + height / 2;

            return point.x >= left && point.x <= right &&
                   point.y >= top && point.y <= bottom;
        }

        // 对于旋转的元件，将世界坐标转换为元件本地坐标
        const localPoint = this.inverseRotatePoint(point, position, rotation);

        // 在本地坐标系中进行边界框检测
        const halfWidth = width / 2;
        const halfHeight = height / 2;

        return localPoint.x >= -halfWidth && localPoint.x <= halfWidth &&
               localPoint.y >= -halfHeight && localPoint.y <= halfHeight;
    }

    /**
     * 计算元件在世界坐标系下的外接包围盒（自动考虑旋转角度）
     * @param {Object} componentOrData - 元件实例或元件数据对象
     * @param {{ x: number, y: number }} position - 中心点世界坐标
     * @param {number} [rotation=0] - 旋转角度（度）
     * @returns {{ left: number, right: number, top: number, bottom: number, width: number, height: number }}
     */
    getComponentWorldBounds(componentOrData, position, rotation = 0) {
        const data = componentOrData?.data || componentOrData || {};
        const rawW = data.dimensions?.width || 80;
        const rawH = data.dimensions?.height || 60;
        const rad = (((rotation || 0) % 360) * Math.PI) / 180;
        const absCos = Math.abs(Math.cos(rad));
        const absSin = Math.abs(Math.sin(rad));
        const effW = rawW * absCos + rawH * absSin;
        const effH = rawW * absSin + rawH * absCos;
        const halfW = effW / 2;
        const halfH = effH / 2;
        return {
            left: position.x - halfW,
            right: position.x + halfW,
            top: position.y - halfH,
            bottom: position.y + halfH,
            width: effW,
            height: effH
        };
    }

    /**
     * 判断两个世界包围盒在给定最小净距下是否发生重叠
     * @param {{ left: number, right: number, top: number, bottom: number }} a
     * @param {{ left: number, right: number, top: number, bottom: number }} b
     * @param {number} [minGap=0]
     * @returns {boolean}
     */
    areBoundsOverlapping(a, b, minGap = 0) {
        const eps = 1e-4;
        return !(
            a.right + minGap <= b.left + eps ||
            a.left + eps >= b.right + minGap ||
            a.bottom + minGap <= b.top + eps ||
            a.top + eps >= b.bottom + minGap
        );
    }

    /**
     * 检测一组待移动/待旋转元件是否与画布中其他静止元件发生重叠
     * @param {Array<Object>} movingComponents - 待检测的元件数组
     * @param {(comp: Object) => { x: number, y: number }} positionResolver - 解析候选中心位置
     * @param {((comp: Object) => number)|null} [rotationResolver=null] - 解析候选旋转角度
     * @param {number} [minGap] - 最小净距
     * @returns {{ mover: Object, obstacle: Object, moverBounds: Object, obstacleBounds: Object }|null}
     */
    doesGroupOverlapOthers(
        movingComponents,
        positionResolver,
        rotationResolver = null,
        minGap = this.componentOverlapGap
    ) {
        const movingIds = new Set(movingComponents.map((c) => c.id));
        const staticComponents = this.components.filter((c) => !movingIds.has(c.id));
        if (staticComponents.length === 0) {
            return null;
        }

        for (const mover of movingComponents) {
            const pos = positionResolver(mover);
            const rot = rotationResolver ? rotationResolver(mover) : (mover.rotation || 0);
            const moverBounds = this.getComponentWorldBounds(mover, pos, rot);

            for (const obstacle of staticComponents) {
                const obstacleBounds = this.getComponentWorldBounds(
                    obstacle,
                    obstacle.position,
                    obstacle.rotation || 0
                );
                if (this.areBoundsOverlapping(moverBounds, obstacleBounds, minGap)) {
                    return { mover, obstacle, moverBounds, obstacleBounds };
                }
            }
        }
        return null;
    }

    /**
     * 在保证不与静止元件重叠的前提下解析拖拽偏移量（支持单选精确贴边推出与单/多选单轴贴边滑动）
     * @param {Array<Object>} selectedComponents - 正在拖拽的元件集合
     * @param {Object<string, { x: number, y: number }>} startPosMap - 拖拽起始坐标映射
     * @param {number} targetDx - 目标世界 X 偏移
     * @param {number} targetDy - 目标世界 Y 偏移
     * @returns {{ dx: number, dy: number, blocked: boolean }}
     */
    resolveDragDeltaWithoutOverlap(selectedComponents, startPosMap, targetDx, targetDy) {
        const minGap = this.componentOverlapGap;
        const posAt = (dx, dy) => (comp) => {
            const orig = startPosMap[comp.id] || comp.position;
            return { x: orig.x + dx, y: orig.y + dy };
        };

        // 1. 目标位置无重叠，直接放行（也支持快速越过障碍物到达另一侧空位）
        const directHit = this.doesGroupOverlapOthers(selectedComponents, posAt(targetDx, targetDy), null, minGap);
        if (!directHit) {
            return { dx: targetDx, dy: targetDy, blocked: false };
        }

        // 读取当前已经处在不重叠位置的偏移量
        const firstComp = selectedComponents[0];
        const firstOrig = startPosMap[firstComp.id] || firstComp.position;
        const currentDx = firstComp.position.x - firstOrig.x;
        const currentDy = firstComp.position.y - firstOrig.y;

        // 2. 单选拖拽时尝试将目标位置精准贴靠到碰撞障碍物的最近无重叠外边缘（保证流畅贴边不留缝）
        if (selectedComponents.length === 1) {
            const mover = directHit.mover;
            const orig = startPosMap[mover.id] || mover.position;
            const mb = directHit.moverBounds;
            const ob = directHit.obstacleBounds;
            const halfW = mb.width / 2;
            const halfH = mb.height / 2;

            const edgeCandidates = [
                { dx: (ob.left - minGap - halfW) - orig.x, dy: targetDy },
                { dx: (ob.right + minGap + halfW) - orig.x, dy: targetDy },
                { dx: targetDx, dy: (ob.top - minGap - halfH) - orig.y },
                { dx: targetDx, dy: (ob.bottom + minGap + halfH) - orig.y }
            ].sort((a, b) => {
                const distA = Math.hypot(a.dx - targetDx, a.dy - targetDy);
                const distB = Math.hypot(b.dx - targetDx, b.dy - targetDy);
                return distA - distB;
            });

            for (const cand of edgeCandidates) {
                if (!this.doesGroupOverlapOthers(selectedComponents, posAt(cand.dx, cand.dy), null, minGap)) {
                    return { dx: cand.dx, dy: cand.dy, blocked: true };
                }
            }
        }

        // 3. 尝试仅沿 X 轴或仅沿 Y 轴滑动（单选与多选通用）
        const slideCandidates = [
            { dx: targetDx, dy: currentDy },
            { dx: currentDx, dy: targetDy }
        ].sort((a, b) => {
            const distA = Math.hypot(a.dx - targetDx, a.dy - targetDy);
            const distB = Math.hypot(b.dx - targetDx, b.dy - targetDy);
            return distA - distB;
        });

        for (const cand of slideCandidates) {
            if (!this.doesGroupOverlapOthers(selectedComponents, posAt(cand.dx, cand.dy), null, minGap)) {
                return { dx: cand.dx, dy: cand.dy, blocked: true };
            }
        }

        // 4. 仍被卡死则停留在上一次合法偏移
        return { dx: currentDx, dy: currentDy, blocked: true };
    }

    /**
     * 以目标点为中心螺旋搜索最近的不与其他元件重叠的合法位置（用于拖放新元件与旋转微调）
     * @param {Object} componentData - 元件数据
     * @param {number} targetX - 目标中心 X
     * @param {number} targetY - 目标中心 Y
     * @param {number} [rotation=0] - 旋转角度（度）
     * @param {Set<string>|null} [excludeIds=null] - 需排除的元件实例 ID 集合
     * @param {number} [minGap] - 最小净距
     * @param {number} [maxRadius=600] - 最大搜索半径
     * @returns {{ x: number, y: number, shifted: boolean, found: boolean }}
     */
    findNearestFreePosition(
        componentData,
        targetX,
        targetY,
        rotation = 0,
        excludeIds = null,
        minGap = this.componentOverlapGap,
        maxRadius = 600
    ) {
        const others = this.components.filter((c) => !(excludeIds && excludeIds.has(c.id)));
        const isFree = (cx, cy) => {
            const bounds = this.getComponentWorldBounds(componentData, { x: cx, y: cy }, rotation);
            for (const other of others) {
                const ob = this.getComponentWorldBounds(other, other.position, other.rotation || 0);
                if (this.areBoundsOverlapping(bounds, ob, minGap)) {
                    return false;
                }
            }
            return true;
        };

        if (isFree(targetX, targetY)) {
            return { x: targetX, y: targetY, shifted: false, found: true };
        }

        const step = 10;
        let best = null;
        let bestDist = Infinity;

        for (let r = step; r <= maxRadius; r += step) {
            // 若当前已找到更近解，即可提前终止更外层搜索
            if (best && r > bestDist) {
                break;
            }
            for (let dx = -r; dx <= r; dx += step) {
                for (let dy of [-r, r]) {
                    const dist = Math.hypot(dx, dy);
                    if (dist > maxRadius || dist >= bestDist) continue;
                    if (isFree(targetX + dx, targetY + dy)) {
                        bestDist = dist;
                        best = { x: targetX + dx, y: targetY + dy };
                    }
                }
            }
            for (let dy = -r + step; dy <= r - step; dy += step) {
                for (let dx of [-r, r]) {
                    const dist = Math.hypot(dx, dy);
                    if (dist > maxRadius || dist >= bestDist) continue;
                    if (isFree(targetX + dx, targetY + dy)) {
                        bestDist = dist;
                        best = { x: targetX + dx, y: targetY + dy };
                    }
                }
            }
        }

        if (best) {
            return { x: best.x, y: best.y, shifted: true, found: true };
        }
        return { x: targetX, y: targetY, shifted: false, found: false };
    }

    /**
     * 选中元件
     * @param {Object} component - 要选中的元件
     */
    /**
     * 选中单个元件（替换当前选择）
     * @param {Object} component - 要选中的元件
     */
    selectComponent(component) {
        // 取消所有当前选中的元件
        this.deselectAllComponents();

        // 选中新元件
        this.selectedComponents = [component];
        component.selected = true;
        this.updateCanvasWireStatusBar();

        const direction = this.getDirectionFromRotation(component.rotation || 0);
        console.log(`选中元件: ${component.data.name} (${direction})`);
    }

    /**
     * 添加元件到多选列表（不替换现有选择）
     * @param {Object} component - 要添加到选择列表的元件
     */
    addToSelection(component) {
        if (!this.selectedComponents.includes(component)) {
            this.selectedComponents.push(component);
            component.selected = true;
            this.updateCanvasWireStatusBar();
            console.log(`添加到多选: ${component.data.name}`);
        }
    }

    /**
     * 从多选列表中移除元件
     * @param {Object} component - 要移除的元件
     */
    removeFromSelection(component) {
        const index = this.selectedComponents.indexOf(component);
        if (index > -1) {
            this.selectedComponents.splice(index, 1);
            component.selected = false;
            this.updateCanvasWireStatusBar();
            console.log(`从多选中移除: ${component.data.name}`);
        }
    }

    /**
     * 切换元件的选中状态
     * @param {Object} component - 要切换的元件
     */
    toggleComponentSelection(component) {
        if (this.selectedComponents.includes(component)) {
            this.removeFromSelection(component);
        } else {
            this.addToSelection(component);
        }
    }

    /**
     * 取消选中所有元件
     */
    deselectAllComponents() {
        this.selectedComponents.forEach(component => {
            component.selected = false;
        });
        this.selectedComponents = [];
        this.updateCanvasWireStatusBar();
        console.log('取消选中所有元件');
    }

    /**
     * 取消选中元件（向后兼容）
     */
    deselectComponent() {
        this.deselectAllComponents();
    }

    /**
     * 处理键盘按下事件
     * @param {KeyboardEvent} e - 键盘事件
     */
    handleKeyDown(e) {
        // 只有在画布获得焦点时才处理键盘事件
        // 或者在拖拽操作后保持撤回功能的可用性
        const isCanvasFocused = this.canvas.contains(document.activeElement) ||
                               document.activeElement === document.body ||
                               document.activeElement === this.canvas;

        // 对于撤回操作，即使焦点不在canvas上也允许执行
        const isUndoRedo = e.ctrlKey && e.key.toLowerCase() === 'z';

        // 调试信息
        if (isUndoRedo) {
            console.log('Ctrl+Z pressed:', {
                isCanvasFocused,
                activeElement: document.activeElement,
                canvas: this.canvas,
                undoStackLength: this.undoStack.length
            });
        }

        if (!isCanvasFocused && !isUndoRedo) {
            return;
        }

        // 处理Ctrl+Z撤回功能
        if (e.ctrlKey && e.key.toLowerCase() === 'z') {
            if (e.shiftKey) {
                // Ctrl+Shift+Z 重做
                this.redo();
            } else {
                // Ctrl+Z 撤回
                this.undo();
            }
            e.preventDefault();
            return;
        }

        switch (e.key.toLowerCase()) {
            case 'delete':
            case 'backspace':
                if (this.selectedConnection) {
                    this.deleteSelectedConnection();
                } else {
                    this.deleteSelectedComponent();
                }
                e.preventDefault();
                break;
            case 'r':
                if (this.selectedComponents.length === 1) {
                    this.rotateSelectedComponent();
                    e.preventDefault();
                }
                break;
            case 'escape':
                this.deselectComponent();
                this.deselectConnection();
                this.draw();
                e.preventDefault();
                break;
        }
    }

    /**
     * 删除选中的元件
     */
    deleteSelectedComponent() {
        if (this.selectedComponents.length === 0) return;

        // 保存状态用于撤回
        this.saveState();

        // 复制要删除的元件列表，避免在遍历时修改原数组
        const componentsToDelete = [...this.selectedComponents];

        componentsToDelete.forEach(component => {
            const componentName = component.data.name;
            const direction = this.getDirectionFromRotation(component.rotation || 0);
            const index = this.components.indexOf(component);

            if (index > -1) {
                // 删除与此元件相关的所有连线
                this.deleteConnectionsForComponent(component.id);
                this.components.splice(index, 1);
                console.log(`删除元件: ${componentName} (${direction})`);
            }
        });

        // 清空选中状态
        this.selectedComponents = [];
        
        // 标记项目为已修改
        this.markProjectAsModified();
        
        // 确保canvas获得焦点，保持键盘事件可用
        this.canvas.focus();
        this.draw();
    }

    /**
     * 删除与指定元件相关的所有连线
     * @param {string} componentId - 元件ID
     */
    deleteConnectionsForComponent(componentId) {
        const connectionsToDelete = this.connections.filter(conn =>
            conn.source.componentId === componentId || conn.target.componentId === componentId
        );

        // 收集需要更新的边
        const sidesToUpdate = new Set();

        connectionsToDelete.forEach(conn => {
            // 从间距管理器注销
            const updatedSides = this.wireSpacingManager.unregisterWire(conn.id);
            updatedSides.forEach(side => {
                sidesToUpdate.add(`${side.componentId}-${side.side}`);
            });

            const index = this.connections.indexOf(conn);
            if (index > -1) {
                this.connections.splice(index, 1);
                console.log(`删除相关连线: ${conn.source.pinName} -> ${conn.target.pinName}`);
            }
        });

        // 更新受影响的连线路径
        sidesToUpdate.forEach(sideKey => {
            const [componentId, side] = sideKey.split('-');
            this.updateConnectionsForSide(componentId, side);
        });
    }

    /**
     * 删除选中的连线
     */
    deleteSelectedConnection() {
        if (!this.selectedConnection) return;

        // 保存状态用于撤回
        this.saveState();

        // 从间距管理器注销
        const updatedSides = this.wireSpacingManager.unregisterWire(this.selectedConnection.id);

        const sourcePin = this.selectedConnection.source.pinName;
        const targetPin = this.selectedConnection.target.pinName;
        const index = this.connections.indexOf(this.selectedConnection);

        if (index > -1) {
            this.connections.splice(index, 1);
            console.log(`删除连线: ${sourcePin} -> ${targetPin}`);
        }

        // 更新受影响的连线路径
        updatedSides.forEach(side => {
            this.updateConnectionsForSide(side.componentId, side.side);
        });

        this.selectedConnection = null;
        this.hoveredConnection = null;
        this.updateCanvasWireStatusBar();
        this.rerouteAllConnections();
        this.draw();
    }

    /**
     * 取消选中连线
     */
    deselectConnection() {
        if (this.selectedConnection) {
            this.selectedConnection.selected = false;
            this.selectedConnection = null;
        }

        // 退出连线编辑模式
        this.pinInteraction.connectionEditMode = false;
        this.pinInteraction.editingConnection = null;
        this.pinInteraction.editingEnd = null;
        this.updateCanvasWireStatusBar();
    }

    /**
     * 更新与指定元件相关的所有连线路径
     * @param {string} componentId - 元件ID
     */
    updateConnectionsForComponent(componentId) {
        // 找到与此元件相关的所有连线
        // 支持手动创建的连线（使用componentId）和导入的连线（使用instanceId）
        const relatedConnections = this.connections.filter(conn => {
            const sourceId = conn.source.instanceId || conn.source.componentId;
            const targetId = conn.target.instanceId || conn.target.componentId;
            return sourceId === componentId || targetId === componentId;
        });

        // 按连线ID排序，确保更新顺序稳定（影响动态长度分配）
        relatedConnections.sort((a, b) => a.id.localeCompare(b.id));

        // 为每个相关连线更新路径
        relatedConnections.forEach(connection => {
            this.updateConnectionPath(connection);
        });
    }

    /**
     * 更新特定元件特定边上的所有连线路径
     * @param {string} componentId - 元件ID
     * @param {string} side - 边名称
     */
    updateConnectionsForSide(componentId, side) {
        // 找到与此元件此边相关的所有连线
        const relatedConnections = this.connections.filter(conn => {
            const sourceId = conn.source.instanceId || conn.source.componentId;
            const targetId = conn.target.instanceId || conn.target.componentId;
            return (sourceId === componentId && conn.source.side === side) ||
                   (targetId === componentId && conn.target.side === side);
        });

        console.log(`更新元件 ${componentId} 边 ${side} 的 ${relatedConnections.length} 条连线路径`);

        // 按连线ID排序，确保更新顺序稳定
        relatedConnections.sort((a, b) => a.id.localeCompare(b.id));

        // 为每个相关连线更新路径
        relatedConnections.forEach(connection => {
            this.updateConnectionPath(connection);
        });
    }

    /**
     * 更新单条连线的路径
     * @param {Object} connection - 连线对象
     */
    updateConnectionPath(connection) {
        // 获取源元件和目标元件
        // 支持手动创建的连线（使用componentId）和导入的连线（使用instanceId）
        const sourceId = connection.source.instanceId || connection.source.componentId;
        const targetId = connection.target.instanceId || connection.target.componentId;

        const sourceComponent = this.components.find(comp => comp.id === sourceId);
        const targetComponent = this.components.find(comp => comp.id === targetId);

        if (!sourceComponent || !targetComponent) {
            console.warn('无法找到连线相关的元件:', connection);
            return;
        }

        // 优先使用pinId，如果没有则使用pinName（向后兼容）
        const sourcePinIdentifier = connection.source.pinId || connection.source.pinName;
        const targetPinIdentifier = connection.target.pinId || connection.target.pinName;

        // 重新计算源引脚和目标引脚的当前位置（考虑旋转）
        const sourcePinPos = this.getRotatedPinPosition(sourceComponent, sourcePinIdentifier);
        const targetPinPos = this.getRotatedPinPosition(targetComponent, targetPinIdentifier);

        if (sourcePinPos && targetPinPos) {
            // 更新连线中的位置信息
            connection.source.position = sourcePinPos;
            connection.target.position = targetPinPos;

            // 获取引脚的边信息（用于计算引出线段）
            const sourcePinInfo = this.getPinInfo(sourceComponent, sourcePinIdentifier);
            const targetPinInfo = this.getPinInfo(targetComponent, targetPinIdentifier);

            if (sourcePinInfo && targetPinInfo) {
                // 计算引出线段端点（使用已固定的长度）
                const sourceOutlet = this.calculateOutletPoint({
                    position: sourcePinPos,
                    side: sourcePinInfo.side,
                    componentId: sourceComponent.id
                }, sourceComponent.rotation || 0, connection.id);

                const targetOutlet = this.calculateOutletPoint({
                    position: targetPinPos,
                    side: targetPinInfo.side,
                    componentId: targetComponent.id
                }, targetComponent.rotation || 0, connection.id);

                // 从引出线段端点开始使用路径规划逻辑
                const mainPath = this.calculateConnectionPath(sourceOutlet, targetOutlet);

                // 构建完整路径：引脚点 -> 引出端点 -> 主路径 -> 目标引出端点 -> 目标引脚点
                connection.path = [
                    sourcePinPos,  // 源引脚点
                    sourceOutlet,  // 源引出端点
                    ...mainPath.slice(1, -1), // 主路径中间点（去掉重复的起点和终点）
                    targetOutlet,  // 目标引出端点
                    targetPinPos   // 目标引脚点
                ];

                // 保存引出线段端点信息和边信息
                connection.source.outletPoint = sourceOutlet;
                connection.source.side = sourcePinInfo.side;
                connection.target.outletPoint = targetOutlet;
                connection.target.side = targetPinInfo.side;
            } else {
                // 如果无法获取引脚边信息，回退到直接路径规划
                console.warn('无法获取引脚边信息，使用直接路径规划');
                connection.path = this.calculateConnectionPath(sourcePinPos, targetPinPos);
            }
        }
    }

    /**
     * 获取元件中指定引脚的完整信息
     * @param {Object} component - 元件对象
     * @param {string} pinIdentifier - 引脚标识（可以是pinId或pinName）
     * @returns {Object|null} 引脚信息或null
     */
    getPinInfo(component, pinIdentifier) {
        const { data, position, rotation } = component;
        const { x: compX, y: compY } = position;

        // 计算元件边界
        const width = data.dimensions?.width || 80;
        const height = data.dimensions?.height || 60;

        const componentRect = {
            x: compX - width / 2,
            y: compY - height / 2,
            width: width,
            height: height
        };

        // 获取所有引脚位置
        const pinCalculator = new CanvasPinPositionCalculator(componentRect);
        const allPins = pinCalculator.calculateAllPositions(data.pins);

        // 找到指定引脚
        let targetPin;
        if (pinIdentifier.includes('-')) {
            // 新的pinId格式：side-order
            const [side, order] = pinIdentifier.split('-');
            targetPin = allPins.find(pin => pin.side === side && pin.order === parseInt(order));
        } else {
            // 兼容旧的pinName格式
            targetPin = allPins.find(pin => pin.pinName === pinIdentifier);
        }

        if (!targetPin) {
            console.warn('未找到引脚:', pinIdentifier, '在元件:', data.name);
            return null;
        }

        // 对引脚位置进行旋转变换
        const rotatedPosition = this.rotatePoint(targetPin.position, { x: compX, y: compY }, rotation);

        return {
            ...targetPin,
            position: rotatedPosition
        };
    }

    /**
     * 获取元件中指定引脚的旋转后位置
     * @param {Object} component - 元件对象
     * @param {string} pinIdentifier - 引脚标识（可以是pinId或pinName）
     * @returns {Object|null} 旋转后的引脚位置或null
     */
    getRotatedPinPosition(component, pinIdentifier) {
        const { data, position, rotation } = component;
        const { x: compX, y: compY } = position;

        // 计算元件边界
        const width = data.dimensions?.width || 80;
        const height = data.dimensions?.height || 60;

        const componentRect = {
            x: compX - width / 2,
            y: compY - height / 2,
            width: width,
            height: height
        };

        // 获取引脚位置（未旋转状态）
        const pinCalculator = new CanvasPinPositionCalculator(componentRect);
        const allPins = pinCalculator.calculateAllPositions(data.pins);

        // 解析引脚标识
        let targetPin;
        if (pinIdentifier.includes('-')) {
            // 新的pinId格式：side-order
            const [side, order] = pinIdentifier.split('-');
            targetPin = allPins.find(pin => pin.side === side && pin.order === parseInt(order));
        } else {
            // 兼容旧的pinName格式
            targetPin = allPins.find(pin => pin.pinName === pinIdentifier);
        }

        if (targetPin) {
            // 对引脚位置进行旋转变换
            return this.rotatePoint(targetPin.position, { x: compX, y: compY }, rotation);
        }

        return null;
    }

    /**
     * 更新连线的端点连接
     * @param {Object} connection - 要更新的连线
     * @param {string} end - 要更新的端点 ('source' 或 'target')
     * @param {Object} newPin - 新的引脚信息
     */
    updateConnectionEnd(connection, end, newPin) {
        // 保存状态用于撤回
        this.saveState();

        // 更新连线端点信息
        if (end === 'source') {
            connection.source = {
                componentId: newPin.componentId,
                pinId: newPin.pinId,          // 新增：引脚唯一标识
                pinName: newPin.pinName,      // 保留：引脚名称（用于显示）
                position: { ...newPin.position }
            };
        } else if (end === 'target') {
            connection.target = {
                componentId: newPin.componentId,
                pinId: newPin.pinId,          // 新增：引脚唯一标识
                pinName: newPin.pinName,      // 保留：引脚名称（用于显示）
                position: { ...newPin.position }
            };
        }

        // 重新执行全局正交分轨避障路由
        this.rerouteAllConnections();

        console.log(`连线端点更新: ${connection.source.pinName} -> ${connection.target.pinName}`);
    }

    /**
     * 旋转选中的元件 (逆时针90度)，旋转前校验是否与其他元件重叠
     */
    rotateSelectedComponent() {
        if (this.selectedComponents.length !== 1) return;

        const component = this.selectedComponents[0];

        // 初始化旋转角度和方向
        const prevRotation = typeof component.rotation === 'undefined' ? 0 : component.rotation;
        const nextRotation = (prevRotation - 90 + 360) % 360;

        // 校验旋转后是否与其他元件重叠；若仅轻度碰擦则尝试小幅微调到最近不重叠空位，否则拦截旋转
        let targetPos = { x: component.position.x, y: component.position.y };
        const collision = this.doesGroupOverlapOthers(
            [component],
            () => targetPos,
            () => nextRotation
        );
        if (collision) {
            const w = component.data?.dimensions?.width || 80;
            const h = component.data?.dimensions?.height || 60;
            const maxNudgeDist = Math.max(w, h) * 0.8 + 40;
            const freePos = this.findNearestFreePosition(
                component.data,
                component.position.x,
                component.position.y,
                nextRotation,
                new Set([component.id]),
                this.componentOverlapGap,
                maxNudgeDist
            );
            if (!freePos.found) {
                this.showSaveNotification('旋转后将与其他元件重叠，请先移开后再旋转');
                this.canvas.focus();
                return;
            }
            targetPos = { x: freePos.x, y: freePos.y };
        }

        // 保存状态用于撤回
        this.saveState();

        component.position.x = targetPos.x;
        component.position.y = targetPos.y;
        component.rotation = nextRotation;
        component.direction = this.getDirectionFromRotation(component.rotation);

        // 旋转后重新执行全局正交分轨避障路由
        this.rerouteAllConnections();

        console.log(`逆时针旋转元件 ${component.data.name} 到 ${component.rotation}° (${component.direction})`);
        // 确保canvas获得焦点，保持键盘事件可用
        this.canvas.focus();
        this.draw();
    }

    /**
     * 检测鼠标位置是否在连线上
     * @param {Object} worldPos - 世界坐标位置
     * @returns {Object|null} 连线对象或null
     */
    getConnectionAtPosition(worldPos) {
        // 遍历所有连线，检测鼠标是否在连线附近
        for (const connection of this.connections) {
            if (this.isPointNearConnection(worldPos, connection)) {
                return connection;
            }
        }
        return null;
    }

    /**
     * 检测鼠标是否在连线编辑符号上
     * @param {Object} worldPos - 世界坐标位置
     * @returns {Object|null} 编辑符号信息或null {connection, end}
     */
    getConnectionEditHandleAtPosition(worldPos) {
        if (!this.pinInteraction.connectionEditMode || !this.selectedConnection) {
            return null;
        }

        const connection = this.selectedConnection;
        const detectionRadius = 20; // 编辑符号的检测半径

        // 检查是否点击了源端编辑符号
        const sourceDistance = Math.sqrt(
            Math.pow(worldPos.x - connection.source.position.x, 2) +
            Math.pow(worldPos.y - connection.source.position.y, 2)
        );

        if (sourceDistance <= detectionRadius) {
            return { connection, end: 'source' };
        }

        // 检查是否点击了目标端编辑符号
        const targetDistance = Math.sqrt(
            Math.pow(worldPos.x - connection.target.position.x, 2) +
            Math.pow(worldPos.y - connection.target.position.y, 2)
        );

        if (targetDistance <= detectionRadius) {
            return { connection, end: 'target' };
        }

        return null;
    }

    /**
     * 检测点是否在连线附近
     * @param {Object} point - 检测点
     * @param {Object} connection - 连线对象
     * @returns {boolean} 是否在连线附近
     */
    isPointNearConnection(point, connection) {
        if (!connection.path || connection.path.length < 2) return false;

        // 按画布缩放比例自适应命中容差，确保缩小时依然容易点中或悬停连线
        const tolerance = Math.max(7, 9 / Math.max(this.scale || 1, 0.35));

        // 计算鼠标与连线的最近距离
        for (let i = 0; i < connection.path.length - 1; i++) {
            const start = connection.path[i];
            const end = connection.path[i + 1];

            if (this.distanceToLineSegment(point, start, end) <= tolerance) {
                return true;
            }
        }

        return false;
    }

    /**
     * 计算点到线段的距离
     * @param {Object} point - 点坐标
     * @param {Object} lineStart - 线段起点
     * @param {Object} lineEnd - 线段终点
     * @returns {number} 距离
     */
    distanceToLineSegment(point, lineStart, lineEnd) {
        const A = point.x - lineStart.x;
        const B = point.y - lineStart.y;
        const C = lineEnd.x - lineStart.x;
        const D = lineEnd.y - lineStart.y;

        const dot = A * C + B * D;
        const lenSq = C * C + D * D;
        let param = -1;

        if (lenSq !== 0) {
            param = dot / lenSq;
        }

        let xx, yy;

        if (param < 0) {
            xx = lineStart.x;
            yy = lineStart.y;
        } else if (param > 1) {
            xx = lineEnd.x;
            yy = lineEnd.y;
        } else {
            xx = lineStart.x + param * C;
            yy = lineStart.y + param * D;
        }

        const dx = point.x - xx;
        const dy = point.y - yy;

        return Math.sqrt(dx * dx + dy * dy);
    }

    /**
     * 选中连线
     * @param {Object} connection - 连线对象
     */
    selectConnection(connection) {
        // 如果已经选中了其他连线，先取消选中
        if (this.selectedConnection && this.selectedConnection !== connection) {
            this.selectedConnection.selected = false;
            this.pinInteraction.connectionEditMode = false;
            this.pinInteraction.editingConnection = null;
            this.pinInteraction.editingEnd = null;
        }

        // 选中新连线
        this.selectedConnection = connection;
        connection.selected = true;

        // 进入连线编辑模式
        this.pinInteraction.connectionEditMode = true;
        this.pinInteraction.editingConnection = connection;

        const sourcePin = connection.source.pinName;
        const targetPin = connection.target.pinName;

        // 获取引脚的边信息，用于显示引出线段方向
        const sourceComponent = this.components.find(c => c.id === connection.source.componentId);
        const targetComponent = this.components.find(c => c.id === connection.target.componentId);

        let sourceOutletDirection = '未知';
        let targetOutletDirection = '未知';

        if (sourceComponent && connection.source.pinId) {
            const sourcePinInfo = this.getPinInfo(sourceComponent, connection.source.pinId);
            if (sourcePinInfo) {
                sourceOutletDirection = this.getOutletDirectionText(sourcePinInfo.side, sourceComponent.rotation || 0);
            }
        }

        if (targetComponent && connection.target.pinId) {
            const targetPinInfo = this.getPinInfo(targetComponent, connection.target.pinId);
            if (targetPinInfo) {
                targetOutletDirection = this.getOutletDirectionText(targetPinInfo.side, targetComponent.rotation || 0);
            }
        }

        console.log(`选中连线 (可编辑): ${sourcePin} -> ${targetPin}`);
        console.log(`引出线段方向: 起始点${sourceOutletDirection}, 结束点${targetOutletDirection}`);
        this.updateCanvasWireStatusBar();
    }

    /**
     * 获取引出线段方向的文本描述
     * @param {string} side - 引脚所在边 ('side1', 'side2', 'side3', 'side4')
     * @param {number} rotation - 元件旋转角度（度）
     * @returns {string} 方向描述文本
     */
    getOutletDirectionText(side, rotation) {
        // 获取基础方向向量
        const direction = this.getPinSideDirection(side, rotation);

        // 将方向向量转换为可读文本
        const threshold = 0.1; // 方向判断阈值

        if (Math.abs(direction.dx) > Math.abs(direction.dy)) {
            // 水平方向为主
            return direction.dx > threshold ? '向右' : '向左';
        } else {
            // 垂直方向为主
            return direction.dy > threshold ? '向下' : '向上';
        }
    }

    /**
     * 检测鼠标位置是否在引脚附近
     * @param {Object} mousePos - 鼠标位置 {x, y}
     * @returns {Object|null} 引脚信息或null
     */
    detectPinAtPosition(mousePos) {
        // 只有在有选中元件时才检测引脚
        if (this.selectedComponents.length === 0) return null;

        const worldPos = this.screenToWorld(mousePos);

        // 在所有选中的元件中查找鼠标悬停的引脚
        for (const component of this.selectedComponents) {
            const { data, position, rotation } = component;
            const { x: compX, y: compY } = position;

            // 计算元件边界
            const width = data.dimensions?.width || 80;
            const height = data.dimensions?.height || 60;
            const halfWidth = width / 2;
            const halfHeight = height / 2;

            // 创建元件矩形区域（未旋转状态）
            const componentRect = {
                x: compX - halfWidth,
                y: compY - halfHeight,
                width: width,
                height: height
            };

            // 获取所有引脚位置（未旋转状态下的位置）
            const pinCalculator = new CanvasPinPositionCalculator(componentRect);
            const allPins = pinCalculator.calculateAllPositions(data.pins);

            // 检测鼠标是否在某个引脚附近
            for (const pin of allPins) {
                // 对引脚位置进行旋转变换
                const rotatedPosition = this.rotatePoint(pin.position, { x: compX, y: compY }, rotation);

                const distance = Math.sqrt(
                    Math.pow(worldPos.x - rotatedPosition.x, 2) +
                    Math.pow(worldPos.y - rotatedPosition.y, 2)
                );

                // 如果鼠标在引脚15像素范围内
                if (distance <= 15) {
                    // 生成唯一的引脚ID：边名-序号
                    const pinId = `${pin.side}-${pin.order}`;

                    return {
                        componentId: component.id,
                        component: component,
                        pinId: pinId,              // 新增：唯一的引脚标识
                        pinName: pin.pinName,      // 保留：引脚名称（用于显示）
                        position: rotatedPosition, // 返回旋转后的实际位置
                        side: pin.side,
                        order: pin.order,          // 新增：引脚序号
                        type: pin.type
                    };
                }
            }
        }

        return null;
    }

    /**
     * 围绕指定点旋转一个点
     * @param {Object} point - 要旋转的点 {x, y}
     * @param {Object} center - 旋转中心点 {x, y}
     * @param {number} angle - 旋转角度（度）
     * @returns {Object} 旋转后的点 {x, y}
     */
    rotatePoint(point, center, angle) {
        const radian = (angle * Math.PI) / 180;
        const cos = Math.cos(radian);
        const sin = Math.sin(radian);

        // 平移到原点
        const translatedX = point.x - center.x;
        const translatedY = point.y - center.y;

        // 旋转
        const rotatedX = translatedX * cos - translatedY * sin;
        const rotatedY = translatedX * sin + translatedY * cos;

        // 平移回原位置
        return {
            x: rotatedX + center.x,
            y: rotatedY + center.y
        };
    }

    /**
     * 逆向旋转一个点（从世界坐标转换为本地坐标）
     * @param {Object} point - 世界坐标点 {x, y}
     * @param {Object} center - 旋转中心点 {x, y}
     * @param {number} angle - 旋转角度（度）
     * @returns {Object} 本地坐标点 {x, y}
     */
    inverseRotatePoint(point, center, angle) {
        const radian = (angle * Math.PI) / 180;
        const cos = Math.cos(radian);
        const sin = Math.sin(radian);

        // 平移到原点
        const translatedX = point.x - center.x;
        const translatedY = point.y - center.y;

        // 逆向旋转（使用转置矩阵）
        const rotatedX = translatedX * cos + translatedY * sin;
        const rotatedY = -translatedX * sin + translatedY * cos;

        // 返回本地坐标（不需要平移回原位置）
        return {
            x: rotatedX,
            y: rotatedY
        };
    }

    /**
     * 绘制引脚连接器（圆圈+号）
     * @param {Object} pin - 引脚信息
     * @param {string} state - 状态 ('normal', 'hover', 'active')
     */
    drawPinConnector(pin, state = 'normal') {
        if (!pin || !pin.position) return;

        this.ctx.save();

        // 根据状态设置颜色
        let color;
        switch (state) {
            case 'hover':
                color = '#1976d2'; // 深蓝
                break;
            case 'active':
                color = '#4caf50'; // 绿色
                break;
            default:
                color = '#2196f3'; // 蓝色
        }

        const { x, y } = pin.position;
        const size = this.pinInteraction.connectorSize / this.scale;
        const crossSize = 12 / this.scale; // +号大小

        // 绘制圆圈
        this.ctx.strokeStyle = color;
        this.ctx.lineWidth = 2 / this.scale;
        this.ctx.beginPath();
        this.ctx.arc(x, y, size / 2, 0, 2 * Math.PI);
        this.ctx.stroke();

        // 绘制+号
        this.ctx.strokeStyle = color;
        this.ctx.lineWidth = 2 / this.scale;
        this.ctx.lineCap = 'round';

        // 水平线
        this.ctx.beginPath();
        this.ctx.moveTo(x - crossSize / 2, y);
        this.ctx.lineTo(x + crossSize / 2, y);
        this.ctx.stroke();

        // 垂直线
        this.ctx.beginPath();
        this.ctx.moveTo(x, y - crossSize / 2);
        this.ctx.lineTo(x, y + crossSize / 2);
        this.ctx.stroke();

        this.ctx.restore();
    }

    /**
     * 处理鼠标滚轮事件
     * @param {WheelEvent} e - 滚轮事件
     */
    handleWheel(e) {
        e.preventDefault();

        const zoomFactor = e.deltaY > 0 ? 0.9 : 1.1;
        this.zoom(zoomFactor, e.clientX, e.clientY);
    }

    /**
     * 缩放画布
     * @param {number} factor - 缩放因子
     * @param {number} centerX - 缩放中心X坐标
     * @param {number} centerY - 缩放中心Y坐标
     */
    zoom(factor, centerX, centerY) {
        const rect = this.canvas.getBoundingClientRect();
        const canvasX = centerX - rect.left;
        const canvasY = centerY - rect.top;

        // 计算缩放前的世界坐标
        const worldX = (canvasX - this.offsetX) / this.scale;
        const worldY = (canvasY - this.offsetY) / this.scale;

        // 应用缩放
        this.scale *= factor;
        this.scale = Math.max(0.1, Math.min(3.0, this.scale));

        // 调整偏移以保持缩放中心不变
        this.offsetX = canvasX - worldX * this.scale;
        this.offsetY = canvasY - worldY * this.scale;

        this.updateZoomDisplay();
        this.draw();
    }

    /**
     * 放大
     */
    zoomIn() {
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;
        this.zoom(1.2, centerX, centerY);
    }

    /**
     * 缩小
     */
    zoomOut() {
        const centerX = this.canvas.width / 2;
        const centerY = this.canvas.height / 2;
        this.zoom(0.8, centerX, centerY);
    }

    /**
     * 重置视图
     */
    resetView() {
        this.scale = 1;
        // 将原点设置在左下角（画布坐标系）
        this.offsetX = 50;  // 左侧留一些边距
        this.offsetY = this.canvas.height - 50;  // 底部留一些边距
        this.updateZoomDisplay();
        this.draw();
    }

    /**
     * 适应视图
     */
    fitView() {
        // TODO: 实现适应视图逻辑
        console.log('适应视图功能开发中...');
    }

    /**
     * 打开固件代码编辑器
     */
    async openFirmwareCodeEditor() {
        console.log('🔧 尝试打开固件代码编辑器');
        console.log('📱 window.mainApp 存在:', !!window.mainApp);
        console.log('📂 currentProject:', window.mainApp?.currentProject);

        // 显示编辑器模态框
        const modal = document.getElementById('code-editor-modal');
        if (modal) {
            modal.style.display = 'flex';

            // 加载项目代码（如果有项目）或显示默认模板
            await this.loadProjectCode();

            // 初始化拖拽与缩放（先清理，避免重复打开叠加监听）
            this.initCodeEditorDrag();
            this.initCodeEditorResize();

            // 初始化事件监听器（移除点击背景关闭的逻辑）
            this.initCodeEditorEvents();
        }
    }

    /**
     * 关闭固件代码编辑器（仅隐藏窗口）。
     * 处于补丁审阅中时保留内存态 `firmwarePatchReviewState` 与审阅 DOM，便于用户先阅读聊天再回来接受/拒绝；落盘仍仅在「保存」或 Accept/Reject All 经 `saveCode` 完成。
     * Accept All 在 `saveCode` 成功写入后会自动调用本方法关闭窗口。
     * @returns {void}
     */
    closeFirmwareCodeEditor() {
        const modal = document.getElementById('code-editor-modal');
        if (modal) {
            modal.style.display = 'none';

            // 重置窗口定位方式，使其下次打开时能正确居中
            const windowEl = document.querySelector('.code-editor-window');
            if (windowEl) {
                windowEl.style.position = '';
                windowEl.style.left = '';
                windowEl.style.top = '';
                windowEl.style.transform = '';
            }

            // 清理事件监听器
            this.cleanupCodeEditorEvents();
            if (typeof this.cleanupCodeEditorDrag === 'function') {
                this.cleanupCodeEditorDrag();
            }
            if (typeof this.cleanupCodeEditorResize === 'function') {
                this.cleanupCodeEditorResize();
            }

            // 不清理 lastSavedCodeContent / firmwarePatchReviewState；再次打开时由 loadProjectCode 恢复审阅 UI
        }
    }

    /**
     * 导出当前项目的代码编辑器内存态（不落盘）
     * @returns {{
     *   currentCodePath: string,
     *   lastSavedCodeContent: string,
     *   draftCodeContent: string,
     *   isEditorOpen: boolean,
     *   firmwarePatchReviewState: object | null
     * }}
     */
    getCodeEditorStateForProject() {
        const modal = document.getElementById('code-editor-modal');
        const textarea = document.getElementById('code-editor-textarea');
        const isEditorOpen = !!(modal && modal.style.display === 'flex');
        const draftCodeContent =
            textarea && typeof textarea.value === 'string' ? textarea.value : '';
        let firmwarePatchReviewState = null;
        if (this.firmwarePatchReviewState && typeof this.firmwarePatchReviewState === 'object') {
            try {
                firmwarePatchReviewState = JSON.parse(JSON.stringify(this.firmwarePatchReviewState));
            } catch {
                firmwarePatchReviewState = null;
            }
        }
        return {
            currentCodePath: String(this.currentCodePath || ''),
            lastSavedCodeContent: String(this.lastSavedCodeContent || ''),
            draftCodeContent,
            isEditorOpen,
            firmwarePatchReviewState
        };
    }

    /**
     * 恢复项目级代码编辑器内存态（不自动打开窗口）
     * @param {{
     *   currentCodePath?: string,
     *   lastSavedCodeContent?: string,
     *   draftCodeContent?: string,
     *   firmwarePatchReviewState?: object | null
     * }} state
     * @returns {void}
     */
    restoreCodeEditorStateForProject(state) {
        const st = state && typeof state === 'object' ? state : {};
        this.currentCodePath = String(st.currentCodePath || '');
        this.lastSavedCodeContent = String(st.draftCodeContent || st.lastSavedCodeContent || '');
        if (Object.prototype.hasOwnProperty.call(st, 'firmwarePatchReviewState')) {
            const fps = st.firmwarePatchReviewState;
            this.firmwarePatchReviewState =
                fps && typeof fps === 'object' ? fps : null;
        } else {
            this.firmwarePatchReviewState = null;
        }
    }

    /**
     * 加载项目代码
     */
    async loadProjectCode() {
        try {
            // 待审阅补丁：优先恢复 diff UI，避免被下方从磁盘/内存加载覆盖
            if (
                this.firmwarePatchReviewState &&
                Array.isArray(this.firmwarePatchReviewState.rows) &&
                this.firmwarePatchReviewState.rows.length > 0
            ) {
                const textarea = document.getElementById('code-editor-textarea');
                const lineNumbers = document.getElementById('code-editor-line-numbers');
                if (!textarea || !lineNumbers) {
                    return;
                }
                const codePath = this.currentCodePath || '未命名.ino';
                const title = document.getElementById('code-editor-title');
                if (title) {
                    const fileName = codePath.split('/').pop();
                    if (window.mainApp?.currentProject) {
                        title.textContent = `固件代码编辑器 - ${fileName}`;
                    } else {
                        title.textContent = `代码编辑器 - ${fileName}`;
                    }
                }
                if (typeof this.firmwarePatchReviewState.originalCode !== 'string') {
                    this.firmwarePatchReviewState.originalCode = String(
                        this.firmwarePatchReviewState.reviewedCode || ''
                    );
                }
                this.renderFirmwarePatchReview('');
                this.refreshFirmwarePatchReviewOutput();
                return;
            }

            let codeContent = '';
            let codePath = '未命名.ino';

            // 首先检查是否有最后保存的代码内容（优先级最高）
            if (this.lastSavedCodeContent && this.currentCodePath) {
                codeContent = this.lastSavedCodeContent;
                codePath = this.currentCodePath;
                console.log('加载最后保存的代码内容');
            }
            // 检查是否有当前项目
            else if (window.mainApp?.currentProject) {
                const projectPath = window.mainApp.currentProject;
                if (String(projectPath).startsWith('marketplace-session://')) {
                    const projectData = await window.mainApp.loadProjectConfig(projectPath);
                    const ino =
                        typeof window.mainApp.pickFirstInoFromMarketplaceBundle === 'function'
                            ? window.mainApp.pickFirstInoFromMarketplaceBundle(projectData.marketplaceBundle)
                            : null;
                    if (ino?.text) {
                        codeContent = ino.text;
                        codePath = `memory:/${ino.relativePath || 'sketch.ino'}`;
                    } else {
                        codeContent = window.mainApp.generateArduinoCode(
                            projectData,
                            projectData.projectName
                        );
                        codePath = `${projectPath}/${projectData.projectName || 'sketch'}.ino`;
                    }
                } else {
                    const projectData = await window.mainApp.loadProjectConfig(projectPath);

                    // 按照项目保存逻辑确定代码文件路径
                    // 优先使用项目名称作为文件名
                    let actualCodePath = `${projectPath}/${projectData.projectName}.ino`;

                    try {
                        // 尝试读取项目名称对应的.ino文件
                        codeContent = await window.electronAPI.loadFile(actualCodePath);
                        codePath = actualCodePath;
                    } catch (error) {
                        try {
                            // 如果不存在，尝试读取默认文件名
                            const defaultCodePath = `${projectPath}/generated_code.ino`;
                            codeContent = await window.electronAPI.loadFile(defaultCodePath);
                            codePath = defaultCodePath;
                        } catch (error2) {
                            // 如果都没有找到，生成新的代码
                            codeContent = window.mainApp.generateArduinoCode(projectData, projectData.projectName);
                            codePath = actualCodePath;
                        }
                    }
                }
            } else {
                // 没有项目时，显示默认Arduino模板代码
                codeContent = this.getDefaultArduinoTemplate();
                codePath = '未命名.ino';
            }

            // 设置编辑器内容
            const textarea = document.getElementById('code-editor-textarea');
            if (textarea) {
                textarea.value = codeContent;
                this.updateCodeEditorLineNumbers();
            }

            // 设置标题
            const title = document.getElementById('code-editor-title');
            if (title) {
                const fileName = codePath.split('/').pop();
                if (window.mainApp?.currentProject) {
                    title.textContent = `固件代码编辑器 - ${fileName}`;
                } else {
                    title.textContent = `代码编辑器 - ${fileName}`;
                }
            }

            // 保存当前代码路径
            this.currentCodePath = codePath;

        } catch (error) {
            console.error('加载项目代码失败:', error);
            alert('加载项目代码失败: ' + error.message);
        }
    }

    /**
     * 获取默认Arduino模板代码
     */
    getDefaultArduinoTemplate() {
        return `void setup() {
  // put your setup code here, to run once:

}

void loop() {
  // put your main code here, to run repeatedly:

}`;
    }

    /**
     * 保存代码
     * @returns {Promise<boolean>} 是否已完成一次有效保存（含无项目目录时的内存暂存）；无法写入且未落盘时返回 false
     */
    async saveCode() {
        try {
            const textarea = document.getElementById('code-editor-textarea');
            if (!textarea) {
                return false;
            }

            let codeContent = textarea.value;
            if (this.firmwarePatchReviewState && typeof this.firmwarePatchReviewState.reviewedCode === 'string') {
                codeContent = this.firmwarePatchReviewState.reviewedCode;
                textarea.value = codeContent;
                this.exitFirmwarePatchReview();
            }

            // 检查是否有当前项目
            if (window.mainApp?.currentProject) {
                // 有项目时，直接保存到当前代码路径
                if (!this.currentCodePath) {
                    return false;
                }
                await window.electronAPI.saveFile(this.currentCodePath, codeContent);
                this.lastSavedCodeContent = codeContent;
                this.showSaveNotification('代码已保存');
            } else {
                // 未保存项目：仅内存级保存，不强制创建/保存项目文件夹
                this.lastSavedCodeContent = codeContent;
                if (!this.currentCodePath || this.currentCodePath.trim() === '') {
                    this.currentCodePath = '未命名.ino';
                }
                this.showSaveNotification('代码已暂存到当前项目会话（内存）');
            }

            return true;
        } catch (error) {
            console.error('保存代码失败:', error);
            alert('保存代码失败: ' + error.message);
            return false;
        }
    }

    /**
     * 将代码保存为新项目
     */
    async saveCodeAsNewProject(codeContent) {
        // 保存调用前的项目状态，用于判断是否真的创建了新项目
        const previousProject = window.mainApp.currentProject;

        try {
            this.exitFirmwarePatchReview();
            // 先关闭代码编辑器，避免层级遮挡问题
            this.closeFirmwareCodeEditor();

            // 直接调用现有的项目保存功能
            await window.mainApp.saveProject();

            // 检查是否真的创建了新项目（currentProject是否发生了变化）
            if (window.mainApp.currentProject && window.mainApp.currentProject !== previousProject) {
                // 确实创建了新项目，现在立即保存代码文件
                const projectName = window.mainApp.currentProject.split('/').pop() || window.mainApp.currentProject.split('\\').pop();
                const codeFilePath = `${window.mainApp.currentProject}/${projectName}.ino`;

                try {
                    // 立即保存代码内容，确保同步
                    await window.electronAPI.saveFile(codeFilePath, codeContent);
                    console.log('代码文件保存成功:', codeFilePath);

                    // 更新当前代码路径，以便后续编辑器重新打开时能正确加载
                    this.currentCodePath = codeFilePath;

                    // 确保代码编辑器重新打开时能加载到最新保存的代码
                    this.lastSavedCodeContent = codeContent;

                } catch (error) {
                    console.warn('保存代码文件时出错:', error);
                    throw error; // 如果代码保存失败，需要让用户知道
                }
            } else {
                // 用户取消了保存或者保存失败，不执行任何操作
                console.log('项目保存被取消或失败，不保存代码文件');
            }
        } catch (error) {
            console.error('创建项目失败:', error);
            throw error; // 重新抛出错误，让调用方处理
        }
    }

    /**
     * 显示保存成功提示
     */
    showSaveNotification(message = '代码已保存') {
        // 创建临时提示元素
        const notification = document.createElement('div');
        notification.textContent = String(message || '代码已保存');
        notification.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background: #28a745;
            color: white;
            padding: 8px 16px;
            border-radius: 4px;
            font-size: 14px;
            z-index: 10001;
            animation: fadeInOut 2s ease-in-out;
        `;

        document.body.appendChild(notification);

        // 2秒后自动移除
        setTimeout(() => {
            if (notification.parentNode) {
                notification.parentNode.removeChild(notification);
            }
        }, 2000);
    }

    /**
     * 更新行号显示
     */
    updateCodeEditorLineNumbers() {
        if (this.firmwarePatchReviewState) {
            return;
        }
        const textarea = document.getElementById('code-editor-textarea');
        const lineNumbers = document.getElementById('code-editor-line-numbers');

        if (!textarea || !lineNumbers) {
            return;
        }

        const lines = textarea.value.split('\n');
        const lineCount = lines.length;

        // 清空现有内容
        lineNumbers.innerHTML = '';

        // 生成行号元素
        for (let i = 1; i <= lineCount; i++) {
            const lineNumber = document.createElement('div');
            lineNumber.textContent = i;
            lineNumber.style.height = '18.2px'; // 与textarea的line-height匹配
            lineNumbers.appendChild(lineNumber);
        }

        // 同步滚动位置
        lineNumbers.scrollTop = textarea.scrollTop;
    }

    /**
     * 初始化代码编辑器拖拽功能
     */
    initCodeEditorDrag() {
        const windowEl = document.querySelector('.code-editor-window');
        const headerEl = document.querySelector('.code-editor-header');

        if (!windowEl || !headerEl) {
            return;
        }

        if (typeof this.cleanupCodeEditorDrag === 'function') {
            this.cleanupCodeEditorDrag();
        }

        let isDragging = false;
        let startX, startY, startLeft, startTop;

        const handleMouseDown = (e) => {
            if (e.target.closest('.code-editor-actions')) {
                return; // 不要在按钮上开始拖拽
            }

            isDragging = true;
            startX = e.clientX;
            startY = e.clientY;

            const rect = windowEl.getBoundingClientRect();
            startLeft = rect.left;
            startTop = rect.top;

            // 将窗口从flexbox居中改为absolute定位以支持拖拽
            windowEl.style.position = 'absolute';
            windowEl.style.left = startLeft + 'px';
            windowEl.style.top = startTop + 'px';
            windowEl.style.transform = 'none';

            document.addEventListener('mousemove', handleMouseMove);
            document.addEventListener('mouseup', handleMouseUp);
        };

        const handleMouseMove = (e) => {
            if (!isDragging) return;

            const deltaX = e.clientX - startX;
            const deltaY = e.clientY - startY;

            const newLeft = startLeft + deltaX;
            const newTop = startTop + deltaY;

            // 限制在视窗范围内
            const maxLeft = window.innerWidth - windowEl.offsetWidth;
            const maxTop = window.innerHeight - windowEl.offsetHeight;

            windowEl.style.left = Math.max(0, Math.min(newLeft, maxLeft)) + 'px';
            windowEl.style.top = Math.max(0, Math.min(newTop, maxTop)) + 'px';
            windowEl.style.transform = 'none'; // 移除居中变换
        };

        const handleMouseUp = () => {
            isDragging = false;
            document.removeEventListener('mousemove', handleMouseMove);
            document.removeEventListener('mouseup', handleMouseUp);
        };

        headerEl.addEventListener('mousedown', handleMouseDown);

        // 保存清理函数
        this.cleanupCodeEditorDrag = () => {
            headerEl.removeEventListener('mousedown', handleMouseDown);
        };
    }

    /**
     * 初始化代码编辑器右下角缩放，宽高限制在视口内（与拖拽边界一致）。
     * @returns {void}
     */
    initCodeEditorResize() {
        const windowEl = document.querySelector('.code-editor-window');
        const handle = document.getElementById('code-editor-resize-handle');
        if (!windowEl || !handle) {
            return;
        }

        if (typeof this.cleanupCodeEditorResize === 'function') {
            this.cleanupCodeEditorResize();
        }

        const MIN_W = 320;
        const MIN_H = 200;

        /**
         * 将窗口从 flex 居中切换为 absolute，并固定当前像素尺寸。
         * @returns {void}
         */
        const ensureAbsolutePositioned = () => {
            if (windowEl.style.position === 'absolute') {
                return;
            }
            const r = windowEl.getBoundingClientRect();
            windowEl.style.position = 'absolute';
            windowEl.style.left = `${r.left}px`;
            windowEl.style.top = `${r.top}px`;
            windowEl.style.transform = 'none';
            windowEl.style.width = `${r.width}px`;
            windowEl.style.height = `${r.height}px`;
        };

        let isResizing = false;

        /**
         * @param {MouseEvent} e - 事件
         * @returns {void}
         */
        const onMouseDown = (e) => {
            e.preventDefault();
            e.stopPropagation();
            ensureAbsolutePositioned();
            isResizing = true;
            const r = windowEl.getBoundingClientRect();
            const startW = r.width;
            const startH = r.height;
            const startLeft = r.left;
            const startTop = r.top;
            const sx = e.clientX;
            const sy = e.clientY;

            /**
             * @param {MouseEvent} ev - 事件
             * @returns {void}
             */
            const onMove = (ev) => {
                if (!isResizing) {
                    return;
                }
                let newW = startW + (ev.clientX - sx);
                let newH = startH + (ev.clientY - sy);
                const maxW = window.innerWidth - startLeft;
                const maxH = window.innerHeight - startTop;
                newW = Math.max(MIN_W, Math.min(newW, maxW));
                newH = Math.max(MIN_H, Math.min(newH, maxH));
                windowEl.style.width = `${newW}px`;
                windowEl.style.height = `${newH}px`;
            };

            /**
             * @returns {void}
             */
            const onUp = () => {
                isResizing = false;
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
            };

            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        };

        handle.addEventListener('mousedown', onMouseDown);

        this.cleanupCodeEditorResize = () => {
            handle.removeEventListener('mousedown', onMouseDown);
        };
    }

    /**
     * 初始化代码编辑器事件监听器
     */
    initCodeEditorEvents() {
        // 保存按钮
        const saveBtn = document.getElementById('save-code-btn');
        if (saveBtn) {
            saveBtn.addEventListener('click', () => this.saveCode());
        }

        // 关闭按钮
        const closeBtn = document.getElementById('close-code-editor');
        if (closeBtn) {
            closeBtn.addEventListener('click', () => this.closeFirmwareCodeEditor());
        }

        const acceptAllReviewBtn = document.getElementById('accept-all-code-review-btn');
        if (acceptAllReviewBtn) {
            acceptAllReviewBtn.addEventListener('click', () => this.acceptAllFirmwarePatchChanges());
        }
        const rejectAllReviewBtn = document.getElementById('reject-all-code-review-btn');
        if (rejectAllReviewBtn) {
            rejectAllReviewBtn.addEventListener('click', () => this.rejectAllFirmwarePatchChanges());
        }

        // 文本区域事件
        const textarea = document.getElementById('code-editor-textarea');
        if (textarea) {
            textarea.addEventListener('input', () => this.updateCodeEditorLineNumbers());
            textarea.addEventListener('scroll', () => this.updateCodeEditorLineNumbers());
            textarea.addEventListener('keydown', (e) => this.handleCodeEditorKeydown(e));
        }

        // 移除点击模态框背景关闭的逻辑，只允许通过关闭按钮退出

        // ESC键关闭
        const handleEscape = (e) => {
            if (e.key === 'Escape') {
                this.closeFirmwareCodeEditor();
            }
        };
        document.addEventListener('keydown', handleEscape);

        // 保存清理函数
        this.cleanupCodeEditorEvents = () => {
            if (saveBtn) saveBtn.removeEventListener('click', () => this.saveCode());
            if (closeBtn) closeBtn.removeEventListener('click', () => this.closeFirmwareCodeEditor());
            if (acceptAllReviewBtn) acceptAllReviewBtn.removeEventListener('click', () => this.acceptAllFirmwarePatchChanges());
            if (rejectAllReviewBtn) rejectAllReviewBtn.removeEventListener('click', () => this.rejectAllFirmwarePatchChanges());
            if (textarea) {
                textarea.removeEventListener('input', () => this.updateCodeEditorLineNumbers());
                textarea.removeEventListener('scroll', () => this.updateCodeEditorLineNumbers());
                textarea.removeEventListener('keydown', (e) => this.handleCodeEditorKeydown(e));
            }
            // 移除模态框点击事件的清理（已移除该功能）
            document.removeEventListener('keydown', handleEscape);
        };
    }

    /**
     * 处理代码编辑器键盘事件
     */
    handleCodeEditorKeydown(e) {
        // Ctrl+S 保存
        if (e.ctrlKey && e.key === 's') {
            e.preventDefault();
            this.saveCode();
        }

        // Tab 键插入制表符
        if (e.key === 'Tab') {
            e.preventDefault();
            const textarea = e.target;
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;

            // 插入制表符
            textarea.value = textarea.value.substring(0, start) + '\t' + textarea.value.substring(end);
            textarea.selectionStart = textarea.selectionEnd = start + 1;

            this.updateCodeEditorLineNumbers();
        }
    }

    /**
     * 在固件编辑器中预览补丁（行级增删审阅）
     * @param {string} patchText
     * @param {{ autoOpen?: boolean }} [options]
     * @returns {Promise<void>}
     */
    async previewFirmwarePatchInEditor(patchText, options = {}) {
        const patch = String(patchText || '').trim();
        if (!patch) return;
        const autoOpen = options.autoOpen !== false;
        const modal = document.getElementById('code-editor-modal');
        if (autoOpen && (!modal || modal.style.display !== 'flex')) {
            await this.openFirmwareCodeEditor();
        }

        const textarea = document.getElementById('code-editor-textarea');
        if (!textarea) return;
        const baseCode = String(textarea.value || this.lastSavedCodeContent || '');
        let rows = this.parseUnifiedPatchRows(patch);
        /** 模型偶发省略 @@ hunk 时严格解析为空；宽松扫描 +/- 行以便仍能进入审阅态 */
        if (!rows.length) {
            rows = this.parseUnifiedPatchRowsLoose(patch);
        }
        if (!rows.length) {
            this.showSaveNotification('补丁预览失败：未识别到可审阅改动行');
            return;
        }
        this.firmwarePatchReviewState = {
            patchText: patch,
            rows,
            reviewedCode: baseCode,
            /** 打开审阅时编辑器中的基准代码，红底区展示，供与合并结果对比 */
            originalCode: baseCode,
            decisionSummary: { addAccepted: 0, addRejected: 0, removeAccepted: 0, removeRejected: 0 }
        };
        this.renderFirmwarePatchReview(baseCode);
        this.refreshFirmwarePatchReviewOutput();
    }

    /**
     * 退出补丁审阅模式（清空内存态并还原为普通编辑器 UI）。
     * 在「保存」合并 `reviewedCode` 后、或「另存为新项目」进入保存向导前调用；关闭窗口不再调用。
     * @returns {void}
     */
    exitFirmwarePatchReview() {
        this.firmwarePatchReviewState = null;
        const content = document.querySelector('.code-editor-content');
        const textarea = document.getElementById('code-editor-textarea');
        const lineNumbers = document.getElementById('code-editor-line-numbers');
        const review = document.getElementById('firmware-diff-review');
        const reviewedOutput = document.getElementById('firmware-reviewed-output');
        const originalOutput = document.getElementById('firmware-original-output');
        const summary = document.getElementById('firmware-diff-summary');
        const acceptAllBtn = document.getElementById('accept-all-code-review-btn');
        const rejectAllBtn = document.getElementById('reject-all-code-review-btn');
        if (review && review.parentNode) review.parentNode.removeChild(review);
        if (reviewedOutput && reviewedOutput.parentNode) reviewedOutput.parentNode.removeChild(reviewedOutput);
        if (originalOutput && originalOutput.parentNode) originalOutput.parentNode.removeChild(originalOutput);
        if (summary && summary.parentNode) summary.parentNode.removeChild(summary);
        const titleEl = document.getElementById('code-editor-title');
        if (titleEl) {
            titleEl.textContent = titleEl.textContent.replace(/（补丁审阅模式）/g, '').trim();
        }
        if (textarea) textarea.style.display = '';
        if (lineNumbers) lineNumbers.style.display = '';
        if (content) content.classList.remove('is-diff-review');
        if (acceptAllBtn) acceptAllBtn.style.display = 'none';
        if (rejectAllBtn) rejectAllBtn.style.display = 'none';
        this.updateCodeEditorLineNumbers();
    }

    /**
     * @param {string} patchText
     * @returns {Array<{ type: 'context'|'add'|'remove', text: string, decision: 'pending'|'accepted'|'rejected' }>}
     */
    parseUnifiedPatchRows(patchText) {
        const lines = String(patchText || '').split('\n');
        /** @type {Array<{ type: 'context'|'add'|'remove', text: string, decision: 'pending'|'accepted'|'rejected' }>} */
        const rows = [];
        let inHunk = false;
        for (const line of lines) {
            if (line.startsWith('@@')) {
                inHunk = true;
                continue;
            }
            if (!inHunk) continue;
            if (line.startsWith('+') && !line.startsWith('+++')) {
                rows.push({ type: 'add', text: line.slice(1), decision: 'pending' });
            } else if (line.startsWith('-') && !line.startsWith('---')) {
                rows.push({ type: 'remove', text: line.slice(1), decision: 'pending' });
            } else if (line.startsWith(' ')) {
                rows.push({ type: 'context', text: line.slice(1), decision: 'accepted' });
            }
        }
        return rows;
    }

    /**
     * 宽松解析：不依赖 @@ hunk，仅按行首 +/- 收集（严格解析为空时兜底，便于审阅态仍可建立）。
     * @param {string} patchText
     * @returns {Array<{ type: 'add'|'remove', text: string, decision: 'pending' }>}
     */
    parseUnifiedPatchRowsLoose(patchText) {
        const lines = String(patchText || '').split('\n');
        /** @type {Array<{ type: 'add'|'remove', text: string, decision: 'pending' }>} */
        const rows = [];
        for (const line of lines) {
            if (line.startsWith('+') && !line.startsWith('+++')) {
                rows.push({ type: 'add', text: line.slice(1), decision: 'pending' });
            } else if (line.startsWith('-') && !line.startsWith('---')) {
                rows.push({ type: 'remove', text: line.slice(1), decision: 'pending' });
            }
        }
        return rows;
    }

    /**
     * @param {string} baseCode
     * @returns {void}
     */
    renderFirmwarePatchReview(baseCode) {
        const content = document.querySelector('.code-editor-content');
        const textarea = document.getElementById('code-editor-textarea');
        const lineNumbers = document.getElementById('code-editor-line-numbers');
        if (!content || !textarea || !lineNumbers || !this.firmwarePatchReviewState) return;

        if (typeof this.firmwarePatchReviewState.originalCode !== 'string') {
            this.firmwarePatchReviewState.originalCode =
                typeof baseCode === 'string'
                    ? baseCode
                    : String(this.firmwarePatchReviewState.reviewedCode || '');
        }

        textarea.style.display = 'none';
        lineNumbers.style.display = 'none';
        content.classList.add('is-diff-review');
        const legacySummary = document.getElementById('firmware-diff-summary');
        if (legacySummary && legacySummary.parentNode) {
            legacySummary.parentNode.removeChild(legacySummary);
        }
        const oldOrphanPre = content.querySelector('#firmware-reviewed-output');
        if (oldOrphanPre && oldOrphanPre.parentNode === content) {
            oldOrphanPre.parentNode.removeChild(oldOrphanPre);
        }

        let review = document.getElementById('firmware-diff-review');
        if (!review) {
            review = document.createElement('div');
            review.id = 'firmware-diff-review';
            content.appendChild(review);
        }
        review.className = 'firmware-diff-review firmware-patch-review-root';
        review.innerHTML = '';

        const afterWrap = document.createElement('div');
        afterWrap.className = 'firmware-review-after-block';
        const afterLabel = document.createElement('div');
        afterLabel.className = 'firmware-review-section-label';
        afterLabel.textContent = '更改后（审阅结果，左侧）';
        const afterPre = document.createElement('pre');
        afterPre.id = 'firmware-reviewed-output';
        afterPre.className = 'firmware-reviewed-output firmware-reviewed-output--panel';
        afterWrap.appendChild(afterLabel);
        afterWrap.appendChild(afterPre);

        const beforeWrap = document.createElement('div');
        beforeWrap.className = 'firmware-review-before-block';
        const beforeLabel = document.createElement('div');
        beforeLabel.className = 'firmware-review-section-label';
        beforeLabel.textContent = '合并前原始代码（右侧对照）';
        const beforePre = document.createElement('pre');
        beforePre.id = 'firmware-original-output';
        beforePre.className = 'firmware-original-output';
        beforeWrap.appendChild(beforeLabel);
        beforeWrap.appendChild(beforePre);

        review.appendChild(afterWrap);
        review.appendChild(beforeWrap);

        const title = document.getElementById('code-editor-title');
        if (title && !String(title.textContent || '').includes('补丁审阅模式')) {
            const base = String(title.textContent || '').split('（')[0].trim();
            title.textContent = `${base}（补丁审阅模式）`;
        }
        const acceptAllBtn = document.getElementById('accept-all-code-review-btn');
        if (acceptAllBtn) acceptAllBtn.style.display = 'inline-flex';
        const rejectAllBtn = document.getElementById('reject-all-code-review-btn');
        if (rejectAllBtn) rejectAllBtn.style.display = 'inline-flex';
    }

    /**
     * 根据审阅决策生成最新代码
     * @returns {void}
     */
    refreshFirmwarePatchReviewOutput() {
        if (!this.firmwarePatchReviewState) return;
        const rows = this.firmwarePatchReviewState.rows;
        const output = [];
        let addAccepted = 0;
        let addRejected = 0;
        let removeAccepted = 0;
        let removeRejected = 0;
        for (const row of rows) {
            if (row.type === 'context') {
                output.push(row.text);
                continue;
            }
            if (row.type === 'remove') {
                if (row.decision === 'rejected') {
                    removeRejected += 1;
                    output.push(row.text);
                } else {
                    removeAccepted += 1;
                }
                continue;
            }
            if (row.type === 'add') {
                if (row.decision !== 'rejected') {
                    addAccepted += 1;
                    output.push(row.text);
                } else {
                    addRejected += 1;
                }
            }
        }
        this.firmwarePatchReviewState.reviewedCode = output.join('\n');
        this.firmwarePatchReviewState.decisionSummary = {
            addAccepted,
            addRejected,
            removeAccepted,
            removeRejected
        };
        const textarea = document.getElementById('code-editor-textarea');
        if (textarea) {
            textarea.value = this.firmwarePatchReviewState.reviewedCode;
        }
        const reviewedOutput = document.getElementById('firmware-reviewed-output');
        if (reviewedOutput) {
            reviewedOutput.textContent = this.firmwarePatchReviewState.reviewedCode;
        }
        const originalOutput = document.getElementById('firmware-original-output');
        if (originalOutput && typeof this.firmwarePatchReviewState.originalCode === 'string') {
            originalOutput.textContent = this.firmwarePatchReviewState.originalCode;
        }
    }

    /**
     * 接受全部补丁并自动保存；保存成功后自动关闭代码编辑器，避免遮挡聊天区。
     * @returns {Promise<void>}
     */
    async acceptAllFirmwarePatchChanges() {
        if (!this.firmwarePatchReviewState) return;
        const rows = this.firmwarePatchReviewState.rows;
        for (const row of rows) {
            if (row.type === 'add' || row.type === 'remove') {
                row.decision = 'accepted';
            }
        }
        this.refreshFirmwarePatchReviewOutput();
        const saved = await this.saveCode();
        if (saved) {
            this.closeFirmwareCodeEditor();
        }
    }

    /**
     * 拒绝全部补丁：仅更新内存中的合并结果与 textarea，不写磁盘；随后自动退出审阅 UI。
     * @returns {void}
     */
    rejectAllFirmwarePatchChanges() {
        if (!this.firmwarePatchReviewState) return;
        const originalCode = String(
            this.firmwarePatchReviewState.originalCode ||
                this.lastSavedCodeContent ||
                ''
        );
        this.firmwarePatchReviewState.reviewedCode = originalCode;
        const textarea = document.getElementById('code-editor-textarea');
        if (textarea) {
            textarea.value = originalCode;
        }
        // 复刻项目（memory:/...）在拒绝补丁后应立即回到打开审阅前代码，避免显示空白编辑器。
        this.lastSavedCodeContent = originalCode;
        this.showSaveNotification('已在内存中拒绝本次改动（未写入磁盘）');
        this.exitFirmwarePatchReview();
    }

    /**
     * 更新鼠标坐标显示
     * @param {MouseEvent} e - 鼠标事件
     */
    updateMouseCoordinates(e) {
        const rect = this.canvas.getBoundingClientRect();
        const canvasX = e.clientX - rect.left;
        const canvasY = e.clientY - rect.top;

        // 转换为展示坐标（保持原点在左下，且第一象限为右上：X/Y 都为正）
        const worldX = Math.round((canvasX - this.offsetX) / this.scale);
        const worldY = Math.round((this.offsetY - canvasY) / this.scale);

        const mouseXElement = document.getElementById('mouse-x');
        const mouseYElement = document.getElementById('mouse-y');

        if (mouseXElement) mouseXElement.textContent = worldX;
        if (mouseYElement) mouseYElement.textContent = worldY;
    }

    /**
     * 更新缩放显示
     */
    updateZoomDisplay() {
        if (this.isReadOnlyPreview) {
            return;
        }
        const zoomPercent = Math.round(this.scale * 100);
        const zoomLevelElement = document.getElementById('zoom-level');
        if (zoomLevelElement) {
            zoomLevelElement.textContent = `${zoomPercent}%`;
        }
    }

    /**
     * 强制重新渲染画布
     */
    forceRender() {
        if (!this.canvas || !this.ctx) return;

        // 确保画布有正确的尺寸
        const container = this.canvas.parentElement;
        if (container) {
            const rect = container.getBoundingClientRect();

            // 检查尺寸是否需要更新
            if (this.canvas.width !== rect.width || this.canvas.height !== rect.height) {
                this.canvas.width = rect.width;
                this.canvas.height = rect.height;
            }
        }

        // 强制重新渲染
        this.draw();
    }

    /**
     * 绘制画布内容
     */
    draw() {
        if (!this.ctx) return;

        // 清空画布
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

        // 保存上下文
        this.ctx.save();

        // 应用变换
        this.ctx.translate(this.offsetX, this.offsetY);
        this.ctx.scale(this.scale, this.scale);

        // 绘制网格
        this.drawGrid();

        // 绘制坐标轴
        this.drawAxes();

        // 绘制其他内容
        this.drawContent();

        // 恢复上下文
        this.ctx.restore();
    }

    /**
     * 绘制网格
     */
    drawGrid() {
        const gridSize = 20;

        this.ctx.strokeStyle = '#e0e0e0';
        this.ctx.lineWidth = 1 / this.scale;

        // 计算可见区域
        const startX = Math.floor(-this.offsetX / this.scale / gridSize) * gridSize;
        const endX = Math.ceil((-this.offsetX + this.canvas.width) / this.scale / gridSize) * gridSize;
        const startY = Math.floor(-this.offsetY / this.scale / gridSize) * gridSize;
        const endY = Math.ceil((-this.offsetY + this.canvas.height) / this.scale / gridSize) * gridSize;

        // 绘制垂直线
        for (let x = startX; x <= endX; x += gridSize) {
            this.ctx.beginPath();
            this.ctx.moveTo(x, startY);
            this.ctx.lineTo(x, endY);
            this.ctx.stroke();
        }

        // 绘制水平线
        for (let y = startY; y <= endY; y += gridSize) {
            this.ctx.beginPath();
            this.ctx.moveTo(startX, y);
            this.ctx.lineTo(endX, y);
            this.ctx.stroke();
        }
    }

    /**
     * 绘制坐标轴
     */
    drawAxes() {
        this.ctx.strokeStyle = '#999';
        this.ctx.lineWidth = 1 / this.scale;

        // X轴（水平线）
        this.ctx.beginPath();
        this.ctx.moveTo(-1000, 0);
        this.ctx.lineTo(1000, 0);
        this.ctx.stroke();

        // Y轴（垂直线）
        this.ctx.beginPath();
        this.ctx.moveTo(0, -1000);
        this.ctx.lineTo(0, 1000);
        this.ctx.stroke();

        // 原点标记（小圆点）
        this.ctx.fillStyle = '#999';
        this.ctx.beginPath();
        this.ctx.arc(0, 0, 3 / this.scale, 0, 2 * Math.PI);
        this.ctx.fill();

        // 添加坐标轴标签
        this.drawAxisLabels();
    }

    /**
     * 绘制坐标轴标签
     */
    drawAxisLabels() {
        this.ctx.fillStyle = '#666';
        this.ctx.font = `${12 / this.scale}px Arial`;
        this.ctx.textAlign = 'center';
        this.ctx.textBaseline = 'middle';

        // X轴标签
        this.ctx.fillText('X', 50, -10);
        // Y轴标签
        this.ctx.fillText('Y', 10, -50);
    }

    /**
     * 绘制画布内容
     */
    drawContent() {
        // 解析当前悬停或选中连线的端点胶囊状态（用于在绘制引脚时切换原外置文字，并在顶层绘制语义色大胶囊）
        const activeCapsuleState = this.getActiveWireCapsuleEndpoints();
        const suppressedPinKeys = activeCapsuleState ? activeCapsuleState.suppressedKeys : null;

        // 绘制所有连线
        this.drawConnections();

        // 绘制临时连线（如果在连线模式）
        if (this.pinInteraction.connectionMode && this.pinInteraction.tempConnection) {
            this.drawTempConnection();
        }

        // 绘制所有元件
        this.components.forEach(component => {
            this.drawComponent(component, suppressedPinKeys);
        });

        // 绘制多选框（如果有多个元件被选中）
        if (this.selectedComponents.length > 1) {
            this.drawMultiSelectionBox();
        }

        // 绘制连线编辑符号（如果处于编辑模式）
        if (this.pinInteraction.connectionEditMode && this.selectedConnection) {
            this.drawConnectionEditHandles(this.selectedConnection);
        }

        // 顶层绘制悬停/选中连线两端的顺线朝向语义色大胶囊
        if (activeCapsuleState && activeCapsuleState.endpoints.length > 0) {
            this.drawActiveWirePinCapsules(activeCapsuleState);
        }

        // 绘制引脚连接器（如果有激活的引脚）
        if (this.pinInteraction.activePin) {
            this.drawPinConnector(this.pinInteraction.activePin, 'normal');
        }

        // 绘制吸附目标连接器（如果有悬停的目标引脚）
        if (this.pinInteraction.hoveredPin) {
            this.drawPinConnector(this.pinInteraction.hoveredPin, 'active');
        }
    }

    /**
     * 绘制多选框
     */
    drawMultiSelectionBox() {
        if (this.selectedComponents.length <= 1) return;

        // 计算所有选中元件的边界框（考虑旋转）
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

        this.selectedComponents.forEach(component => {
            const data = component.data || component;
            const width = data.dimensions?.width || 80;
            const height = data.dimensions?.height || 60;
            const halfWidth = width / 2;
            const halfHeight = height / 2;
            const rotation = component.rotation || 0;

            // 获取元件中心点
            const center = component.position;

            // 获取元件的四个角点（相对于中心点）
            const corners = [
                { x: -halfWidth, y: -halfHeight }, // 左上
                { x: halfWidth, y: -halfHeight },  // 右上
                { x: halfWidth, y: halfHeight },   // 右下
                { x: -halfWidth, y: halfHeight }   // 左下
            ];

            // 对每个角点应用旋转变换
            corners.forEach(corner => {
                const rotatedCorner = this.rotatePoint(corner, { x: 0, y: 0 }, rotation);

                // 转换为世界坐标
                const worldX = center.x + rotatedCorner.x;
                const worldY = center.y + rotatedCorner.y;

                minX = Math.min(minX, worldX);
                minY = Math.min(minY, worldY);
                maxX = Math.max(maxX, worldX);
                maxY = Math.max(maxY, worldY);
            });
        });

        // 添加一些边距
        const padding = 10;
        minX -= padding;
        minY -= padding;
        maxX += padding;
        maxY += padding;

        // 设置虚线样式
        this.ctx.save();
        this.ctx.strokeStyle = '#2196f3'; // 蓝色
        this.ctx.lineWidth = 2 / this.scale; // 根据缩放调整线宽
        this.ctx.setLineDash([8 / this.scale, 4 / this.scale]); // 虚线模式

        // 绘制虚线框
        this.ctx.strokeRect(minX, minY, maxX - minX, maxY - minY);

        this.ctx.restore();
    }

    /**
     * 绘制单个元件
     * @param {Object} component - 元件实例
     * @param {Set<string>|null} [suppressedPinKeys] - 当前已切换为大胶囊而需隐藏常规标签的引脚键集合
     */
    drawComponent(component, suppressedPinKeys = null) {
        const { data, position, selected, rotation } = component;
        const { x, y } = position;

        if (!this.ctx) return;

        this.ctx.save();

        // 应用旋转变换
        if (rotation && rotation !== 0) {
            this.ctx.translate(x, y);
            this.ctx.rotate((rotation * Math.PI) / 180);
            this.ctx.translate(-x, -y);
        }

        // 创建元件矩形区域（以元件中心为基准）
        const width = data.dimensions?.width || 80;
        const height = data.dimensions?.height || 60;

        const componentRect = {
            x: x - width / 2,
            y: y - height / 2,
            width: width,
            height: height
        };

        // 绘制元件主体
        this.drawComponentBody(componentRect, data.name, selected);

        // 绘制引脚
        this.drawComponentPins(componentRect, data.pins, component.id, suppressedPinKeys);

        // 如果元件被选中，绘制选中框
        if (selected) {
            this.drawSelectionBox(componentRect);
        }

        // 恢复上下文状态，确保元件名称不跟随元件旋转
        this.ctx.restore();

        // 重新保存上下文，用于绘制元件名称
        this.ctx.save();

        // 绘制元件名称（不跟随元件旋转）
        this.drawComponentName(componentRect, data.name, rotation || 0);

        this.ctx.restore();
    }

    /**
     * 绘制元件主体（带圆角）
     * @param {Object} rect - 元件矩形区域
     * @param {string} name - 元件名称
     * @param {boolean} selected - 是否被选中
     */
    drawComponentBody(rect, name, selected = false) {
        // 绘制元件主体矩形（带圆角）
        if (selected) {
            // 选中状态使用不同的颜色
            this.ctx.fillStyle = '#e3f2fd';
            this.ctx.strokeStyle = '#2196f3';
            this.ctx.lineWidth = 3 / this.scale;
        } else {
            this.ctx.fillStyle = '#f0f0f0';
            this.ctx.strokeStyle = '#333';
            this.ctx.lineWidth = 2 / this.scale;
        }

        // 计算圆角半径（参照元件预览SVG的4px，考虑缩放）
        const radius = 4 / this.scale;

        // 绘制圆角矩形
        this.roundedRect(rect.x, rect.y, rect.width, rect.height, radius);

        this.ctx.fill();
        this.ctx.stroke();
    }

    /**
     * 绘制选中框
     * @param {Object} rect - 元件矩形区域
     */
    drawSelectionBox(rect) {
        const padding = 6 / this.scale; // 选中框与元件之间的间距
        const isBlocked = Boolean(this.isDraggingComponents && this.isOverlapBlocked);

        this.ctx.strokeStyle = isBlocked ? '#ef4444' : '#2196f3';
        this.ctx.lineWidth = 2 / this.scale;
        this.ctx.setLineDash([5 / this.scale, 5 / this.scale]); // 虚线

        const selectionRect = {
            x: rect.x - padding,
            y: rect.y - padding,
            width: rect.width + 2 * padding,
            height: rect.height + 2 * padding
        };

        // 绘制虚线框
        this.ctx.strokeRect(selectionRect.x, selectionRect.y, selectionRect.width, selectionRect.height);

        // 重置线条样式
        this.ctx.setLineDash([]);
    }

    /**
     * 绘制圆角矩形路径
     * @param {number} x - X坐标
     * @param {number} y - Y坐标
     * @param {number} width - 宽度
     * @param {number} height - 高度
     * @param {number} radius - 圆角半径
     */
    roundedRect(x, y, width, height, radius) {
        this.ctx.beginPath();
        this.ctx.moveTo(x + radius, y);
        this.ctx.lineTo(x + width - radius, y);
        this.ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
        this.ctx.lineTo(x + width, y + height - radius);
        this.ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
        this.ctx.lineTo(x + radius, y + height);
        this.ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
        this.ctx.lineTo(x, y + radius);
        this.ctx.quadraticCurveTo(x, y, x + radius, y);
        this.ctx.closePath();
    }

    /**
     * 创建连线
     * @param {Object} sourcePin - 源引脚
     * @param {Object} targetPin - 目标引脚
     */
    createConnection(sourcePin, targetPin) {
        // 生成连线ID
        const connectionId = `conn_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

        // 获取源和目标元件的旋转角度
        const sourceComponent = this.components.find(c => c.id === sourcePin.componentId);
        const targetComponent = this.components.find(c => c.id === targetPin.componentId);

        const sourceRotation = sourceComponent?.rotation || 0;
        const targetRotation = targetComponent?.rotation || 0;

        // 1. 先注册连线到间距管理器（分配长度）
        const wireInfo = {
            source: {
                componentId: sourcePin.componentId,
                side: sourcePin.side,
                pinName: sourcePin.pinName
            },
            target: {
                componentId: targetPin.componentId,
                side: targetPin.side,
                pinName: targetPin.pinName
            },
            path: [] // 暂时为空，后续更新
        };

        this.wireSpacingManager.registerWire(connectionId, wireInfo);

        // 2. 使用分配的长度计算正确的引出端点
        const sourceOutlet = this.calculateOutletPoint({
            position: sourcePin.position,
            side: sourcePin.side,
            componentId: sourcePin.componentId
        }, sourceRotation, connectionId);

        const targetOutlet = this.calculateOutletPoint({
            position: targetPin.position,
            side: targetPin.side,
            componentId: targetPin.componentId
        }, targetRotation, connectionId);

        // 3. 从引出线段端点开始使用现有的路径规划逻辑
        const mainPath = this.calculateConnectionPath(sourceOutlet, targetOutlet);

        // 4. 构建完整路径：引脚点 -> 引出端点 -> 主路径 -> 目标引出端点 -> 目标引脚点
        const fullPath = [
            sourcePin.position,  // 源引脚点
            sourceOutlet,        // 源引出端点
            ...mainPath.slice(1, -1), // 主路径中间点（去掉重复的起点和终点）
            targetOutlet,        // 目标引出端点
            targetPin.position   // 目标引脚点
        ];

        const connection = {
            id: connectionId,
            source: {
                componentId: sourcePin.componentId,
                pinId: sourcePin.pinId,          // 新增：引脚唯一标识
                pinName: sourcePin.pinName,      // 保留：引脚名称（用于显示）
                position: { ...sourcePin.position },
                side: sourcePin.side,            // 新增：引脚所在边
                outletPoint: sourceOutlet         // 新增：引出线段端点
            },
            target: {
                componentId: targetPin.componentId,
                pinId: targetPin.pinId,          // 新增：引脚唯一标识
                pinName: targetPin.pinName,      // 保留：引脚名称（用于显示）
                position: { ...targetPin.position },
                side: targetPin.side,            // 新增：引脚所在边
                outletPoint: targetOutlet         // 新增：引出线段端点
            },
            path: fullPath,
            style: {
                color: '#2196f3',
                width: 2
            },
            createdAt: new Date()
        };

        this.connections.push(connection);

        // 5. 更新wireInfo中的路径并执行全局正交分轨避障重排
        wireInfo.path = fullPath;
        this.rerouteAllConnections();

        return connection;
    }

    /**
     * 计算引脚的引出线段端点
     * @param {Object} pin - 引脚信息 (包含side, position, componentId等)
     * @param {number} componentRotation - 元件旋转角度（度）
     * @param {string} wireId - 连线ID（用于计算动态长度）
     * @returns {Object} 引出线段端点位置
     */
    calculateOutletPoint(pin, componentRotation = 0, wireId = null) {
        // 获取引出线段长度
        let outletLength = 10; // 默认长度

        if (wireId && pin.componentId && pin.side) {
            // 使用间距管理器获取固定长度（或计算新长度）
            outletLength = this.wireSpacingManager.calculateOutletLength(
                pin.componentId,
                pin.side,
                wireId
            );
        }

        // 获取引脚所在边的方向向量（考虑元件旋转）
        const direction = this.getPinSideDirection(pin.side, componentRotation);

        // 计算引出线段端点：从引脚位置沿所在边方向引出指定长度
        const outletPoint = {
            x: pin.position.x + direction.dx * outletLength,
            y: pin.position.y + direction.dy * outletLength
        };

        return outletPoint;
    }

    /**
     * 获取引脚所在边的方向向量（考虑元件旋转）
     * @param {string} side - 引脚所在边 ('side1', 'side2', 'side3', 'side4')
     * @param {number} componentRotation - 元件旋转角度（度）
     * @returns {Object} 方向向量 {dx, dy}
     */
    getPinSideDirection(side, componentRotation = 0) {
        // 基础方向映射（未旋转状态）
        const baseDirections = {
            'side1': { dx: 0, dy: -1 },  // 上边：向上
            'side2': { dx: 1, dy: 0 },   // 右边：向右
            'side3': { dx: 0, dy: 1 },   // 下边：向下
            'side4': { dx: -1, dy: 0 }   // 左边：向左
        };

        const baseDirection = baseDirections[side];
        if (!baseDirection) {
            console.warn('未知的引脚边:', side);
            return { dx: 0, dy: 1 }; // 默认向下
        }

        // 如果元件有旋转，需要对方向向量进行旋转变换
        if (componentRotation !== 0) {
            const radian = (componentRotation * Math.PI) / 180;
            const cos = Math.cos(radian);
            const sin = Math.sin(radian);

            // 对方向向量进行旋转变换
            const rotatedDx = baseDirection.dx * cos - baseDirection.dy * sin;
            const rotatedDy = baseDirection.dx * sin + baseDirection.dy * cos;

            return {
                dx: rotatedDx,
                dy: rotatedDy
            };
        }

        return baseDirection;
    }

    /**
     * 计算连线路径（智能折线）
     * @param {Object} startPos - 起始位置
     * @param {Object} endPos - 结束位置
     * @returns {Array} 路径点数组
     */
    calculateConnectionPath(startPos, endPos) {
        const points = [];

        // 计算水平和垂直距离
        const dx = endPos.x - startPos.x;
        const dy = endPos.y - startPos.y;

        // 强制使用正交线段，移除直线连接的逻辑
        // 计算中间点（使用曼哈顿距离的折线）
        const midX = startPos.x + dx / 2;
        const midY = startPos.y + dy / 2;

        // 根据距离大小决定折线策略
        if (Math.abs(dx) > Math.abs(dy)) {
            // 水平距离更大：先水平移动，再垂直移动
            points.push(startPos);
            points.push({ x: midX, y: startPos.y });
            points.push({ x: midX, y: endPos.y });
            points.push(endPos);
        } else {
            // 垂直距离更大：先垂直移动，再水平移动
            points.push(startPos);
            points.push({ x: startPos.x, y: midY });
            points.push({ x: endPos.x, y: midY });
            points.push(endPos);
        }

        return points;
    }

    /**
     * 对整张画布的所有连线执行代价感知正交分轨避障重排，并同步每个连线的电气语义配色。
     * @returns {void}
     */
    rerouteAllConnections() {
        if (!Array.isArray(this.connections) || this.connections.length === 0) {
            return;
        }

        const router = typeof window !== 'undefined' ? window.FastHardwareWireRouter : null;

        /** @type {Array<{ id: string, connection: Object, source: Object, target: Object }>} */
        const requests = [];

        for (const connection of this.connections) {
            const sourceId = connection.source?.instanceId || connection.source?.componentId;
            const targetId = connection.target?.instanceId || connection.target?.componentId;
            const sourceComponent = this.components.find((comp) => comp.id === sourceId);
            const targetComponent = this.components.find((comp) => comp.id === targetId);
            if (!sourceComponent || !targetComponent) {
                continue;
            }

            const sourcePinIdentifier = connection.source.pinId || connection.source.pinName;
            const targetPinIdentifier = connection.target.pinId || connection.target.pinName;
            const sourcePinPos = this.getRotatedPinPosition(sourceComponent, sourcePinIdentifier);
            const targetPinPos = this.getRotatedPinPosition(targetComponent, targetPinIdentifier);
            const sourcePinInfo = this.getPinInfo(sourceComponent, sourcePinIdentifier);
            const targetPinInfo = this.getPinInfo(targetComponent, targetPinIdentifier);

            if (!sourcePinPos || !targetPinPos) {
                continue;
            }

            connection.source.position = sourcePinPos;
            connection.target.position = targetPinPos;
            if (sourcePinInfo) {
                connection.source.side = sourcePinInfo.side;
                connection.source.pinType = sourcePinInfo.type;
            }
            if (targetPinInfo) {
                connection.target.side = targetPinInfo.side;
                connection.target.pinType = targetPinInfo.type;
            }

            // 同步解析电气语义颜色（电源正红、接地黑、数字/I2C 绿、模拟黄、特殊紫）
            const semanticColor = this.resolveConnectionColor(connection, sourcePinInfo, targetPinInfo);
            if (!connection.style || typeof connection.style !== 'object') {
                connection.style = { color: semanticColor, width: 2.4 };
            } else {
                connection.style.color = semanticColor;
            }

            const sourceDir = sourcePinInfo
                ? this.getPinSideDirection(sourcePinInfo.side, sourceComponent.rotation || 0)
                : { dx: 1, dy: 0 };
            const targetDir = targetPinInfo
                ? this.getPinSideDirection(targetPinInfo.side, targetComponent.rotation || 0)
                : { dx: -1, dy: 0 };

            requests.push({
                id: connection.id,
                connection,
                source: {
                    componentId: sourceComponent.id,
                    pos: sourcePinPos,
                    dir: sourceDir
                },
                target: {
                    componentId: targetComponent.id,
                    pos: targetPinPos,
                    dir: targetDir
                }
            });
        }

        if (router && typeof router.routeAllWires === 'function' && requests.length > 0) {
            const routedMap = router.routeAllWires(this.components, requests);
            for (const req of requests) {
                const newPath = routedMap.get(req.id);
                if (Array.isArray(newPath) && newPath.length >= 2) {
                    req.connection.path = newPath;
                    const reg = this.wireSpacingManager?.wireRegistry?.get?.(req.id);
                    if (reg) {
                        reg.path = newPath;
                    }
                }
            }
        } else {
            // 若路由器未加载，平滑回退到单条正交更新
            for (const req of requests) {
                this.updateConnectionPath(req.connection);
            }
        }
    }

    /**
     * 解析连线的电气语义颜色（对齐元件绘制页 5 类引脚类型，相邻允许同色）。
     * @param {Object} connection - 连线对象
     * @param {Object|null} [sourcePinInfo] - 可选已查询的源引脚信息
     * @param {Object|null} [targetPinInfo] - 可选已查询的目标引脚信息
     * @returns {string} 颜色十六进制字符串
     */
    resolveConnectionColor(connection, sourcePinInfo = null, targetPinInfo = null) {
        const router = typeof window !== 'undefined' ? window.FastHardwareWireRouter : null;

        let sInfo = sourcePinInfo;
        let tInfo = targetPinInfo;

        if (!sInfo) {
            const sourceId = connection.source?.instanceId || connection.source?.componentId;
            const sourceComponent = this.components.find((comp) => comp.id === sourceId);
            if (sourceComponent) {
                sInfo = this.getPinInfo(sourceComponent, connection.source.pinId || connection.source.pinName);
            }
            if (!sInfo) {
                sInfo = { type: connection.source?.pinType, pinName: connection.source?.pinName };
            }
        }
        if (!tInfo) {
            const targetId = connection.target?.instanceId || connection.target?.componentId;
            const targetComponent = this.components.find((comp) => comp.id === targetId);
            if (targetComponent) {
                tInfo = this.getPinInfo(targetComponent, connection.target.pinId || connection.target.pinName);
            }
            if (!tInfo) {
                tInfo = { type: connection.target?.pinType, pinName: connection.target?.pinName };
            }
        }

        if (router && typeof router.resolveWireSemanticColor === 'function') {
            return router.resolveWireSemanticColor(sInfo, tInfo, connection.style);
        }

        // 兜底配色映射
        const types = [sInfo?.type, tInfo?.type];
        if (types.includes('ground')) return '#212529';
        if (types.includes('power')) return '#e53935';
        if (types.includes('analog_io')) return '#d99b00';
        if (types.includes('special')) return '#7c3aed';
        return '#2e9e45';
    }

    /**
     * 获取当前允许生效的悬停连线：
     * - 当存在选定（已进入连线屏蔽态 hasDimming = true）时，鼠标悬停在屏蔽中的其他连线上不解除其屏蔽，返回 null；
     * - 仅允许悬停在当前聚焦集合内（focusedSet）的连线，或非屏蔽态下的任意连线生效。
     * @param {{ hasDimming: boolean, focusedSet: Set<Object> }|null} [focusState]
     * @returns {Object|null}
     */
    getEffectiveHoveredWire(focusState = null) {
        if (!this.hoveredConnection) {
            return null;
        }
        const state = focusState || this.getFocusedConnectionsState();
        if (state.hasDimming && !state.focusedSet.has(this.hoveredConnection)) {
            return null;
        }
        return this.hoveredConnection;
    }

    /**
     * 更新画布顶部标题栏的连线状态胶囊（悬停或选中连线时单行显示「元件A：引脚 ↔ 元件B：引脚」，超长自动省略不换行）。
     * 当已选中某根连线或进入连线屏蔽态时，悬停在被屏蔽的其他连线上不会抢占标题栏显示。
     * @returns {void}
     */
    updateCanvasWireStatusBar() {
        if (this.isReadOnlyPreview || typeof document === 'undefined') {
            return;
        }
        const bar = document.getElementById('canvas-wire-status');
        if (!bar) {
            return;
        }
        const effectiveHover = this.getEffectiveHoveredWire();
        const targetConn = effectiveHover || this.selectedConnection;
        if (!targetConn) {
            bar.hidden = true;
            bar.classList.remove('is-selected');
            bar.removeAttribute('title');
            return;
        }

        const srcId = targetConn.source?.instanceId || targetConn.source?.componentId;
        const tgtId = targetConn.target?.instanceId || targetConn.target?.componentId;
        const srcComp = this.components.find((c) => c.id === srcId);
        const tgtComp = this.components.find((c) => c.id === tgtId);

        const srcCompName = srcComp?.data?.name || srcId || '未知元件';
        const tgtCompName = tgtComp?.data?.name || tgtId || '未知元件';
        const srcPinName = targetConn.source?.pinName || targetConn.source?.pinId || '';
        const tgtPinName = targetConn.target?.pinName || targetConn.target?.pinId || '';
        const color = this.resolveConnectionColor(targetConn);

        const dotEl = document.getElementById('wire-status-dot');
        const srcCompEl = document.getElementById('wire-status-src-comp');
        const srcPinEl = document.getElementById('wire-status-src-pin');
        const tgtCompEl = document.getElementById('wire-status-tgt-comp');
        const tgtPinEl = document.getElementById('wire-status-tgt-pin');

        if (dotEl) dotEl.style.backgroundColor = color;
        if (srcCompEl) srcCompEl.textContent = srcCompName;
        if (srcPinEl) srcPinEl.textContent = srcPinName ? `：${srcPinName}` : '';
        if (tgtCompEl) tgtCompEl.textContent = tgtCompName;
        if (tgtPinEl) tgtPinEl.textContent = tgtPinName ? `：${tgtPinName}` : '';

        bar.title = `${srcCompName}：${srcPinName} ↔ ${tgtCompName}：${tgtPinName}`;
        bar.classList.toggle('is-selected', Boolean(this.selectedConnection && targetConn === this.selectedConnection));
        bar.hidden = false;
    }

    /**
     * 计算当前处于聚焦高亮与屏蔽状态的连线集合：
     * - 仅在「点击选中连线」或「选中元件」时触发无关连线淡化屏蔽（hasDimming = true）；
     * - 鼠标悬停连线不屏蔽其他线条（避免划过密集走线时连续跳变晃眼），仅轻微加粗悬停线并同步标题栏提示。
     * @returns {{ hasDimming: boolean, focusedSet: Set<Object>, hoveredWire: Object|null }}
     */
    getFocusedConnectionsState() {
        /** @type {Set<Object>} */
        const focusedSet = new Set();

        if (this.selectedConnection) {
            focusedSet.add(this.selectedConnection);
        }
        if (this.selectedComponents && this.selectedComponents.length > 0) {
            const selectedIds = new Set(this.selectedComponents.map((c) => c.id));
            for (const conn of this.connections) {
                const sId = conn.source?.instanceId || conn.source?.componentId;
                const tId = conn.target?.instanceId || conn.target?.componentId;
                if (selectedIds.has(sId) || selectedIds.has(tId)) {
                    focusedSet.add(conn);
                }
            }
        }

        const hasDimming = focusedSet.size > 0;
        const effectiveHoveredWire =
            this.hoveredConnection && (!hasDimming || focusedSet.has(this.hoveredConnection))
                ? this.hoveredConnection
                : null;

        return {
            hasDimming,
            focusedSet,
            hoveredWire: effectiveHoveredWire
        };
    }

    /**
     * 绘制所有连线（分层：先绘常规/淡化连线，再在顶层绘选中聚焦连线或悬停微高亮连线）。
     */
    drawConnections() {
        if (!Array.isArray(this.connections) || this.connections.length === 0) {
            return;
        }

        const { hasDimming, focusedSet, hoveredWire } = this.getFocusedConnectionsState();

        // 1. 先绘制非顶层连线（仅选中态激活 hasDimming 时淡化无关线至 0.16）
        for (const connection of this.connections) {
            if (focusedSet.has(connection) || connection === hoveredWire) {
                continue;
            }
            this.drawConnection(connection, {
                dimmed: hasDimming,
                focused: false,
                hoverOnly: false
            });
        }

        // 2. 绘制选中聚焦高亮连线（置于顶层）
        for (const connection of this.connections) {
            if (!focusedSet.has(connection) || connection === hoveredWire) {
                continue;
            }
            this.drawConnection(connection, {
                dimmed: false,
                focused: true,
                hoverOnly: false
            });
        }

        // 3. 若有鼠标悬停连线，置顶做克制微加粗提示（不引发其他线条屏蔽跳变）
        if (hoveredWire) {
            const isAlsoFocused = focusedSet.has(hoveredWire);
            this.drawConnection(hoveredWire, {
                dimmed: false,
                focused: isAlsoFocused,
                hoverOnly: !isAlsoFocused
            });
        }
    }

    /**
     * 追踪带流畅圆角的正交折线子路径（Wokwi 风格 arcTo 圆角）。
     * @param {Array<{ x: number, y: number }>} points - 折线路径点
     * @param {number} maxRadius - 最大圆角半径（世界坐标）
     */
    traceRoundedWirePath(points, maxRadius = 7) {
        this.ctx.beginPath();
        this.ctx.moveTo(points[0].x, points[0].y);

        if (points.length === 2) {
            this.ctx.lineTo(points[1].x, points[1].y);
            return;
        }

        for (let i = 1; i < points.length - 1; i++) {
            const prev = points[i - 1];
            const curr = points[i];
            const next = points[i + 1];

            const lenA = Math.hypot(curr.x - prev.x, curr.y - prev.y);
            const lenB = Math.hypot(next.x - curr.x, next.y - curr.y);
            const r = Math.min(maxRadius, lenA * 0.45, lenB * 0.45);

            if (r > 0.5) {
                this.ctx.arcTo(curr.x, curr.y, next.x, next.y, r);
            } else {
                this.ctx.lineTo(curr.x, curr.y);
            }
        }

        const last = points[points.length - 1];
        this.ctx.lineTo(last.x, last.y);
    }

    /**
     * 绘制单条连线（Wokwi 风格：电气语义色 + 统一细腻线宽 + 流畅圆角 + 白色双层护边 + 选中聚焦高亮）。
     * @param {Object} connection - 连线对象
     * @param {{ dimmed?: boolean, focused?: boolean, hoverOnly?: boolean }} [renderState]
     */
    drawConnection(connection, renderState = {}) {
        const pts =
            Array.isArray(connection.path) && connection.path.length >= 2
                ? connection.path
                : connection.source?.position && connection.target?.position
                  ? [connection.source.position, connection.target.position]
                  : null;
        if (!pts) return;

        const isSelected = Boolean(connection.selected || this.selectedConnection === connection);
        const isHoverOnly = Boolean(renderState.hoverOnly);
        const isFocused = Boolean(renderState.focused || isSelected);
        const isDimmed = Boolean(renderState.dimmed && !isFocused && !isHoverOnly);

        const wireColor = this.resolveConnectionColor(connection);
        const safeScale = Math.max(this.scale || 1, 0.25);

        // 统一精细线宽：悬停仅克制微加粗(+0.6px)不发强光，选中态醒目加粗
        const baseScreenWidth = isSelected ? 3.4 : isFocused ? 3.0 : isHoverOnly ? 2.9 : 2.3;
        const wireWidth = baseScreenWidth / safeScale;
        const haloWidth = wireWidth + (isFocused ? 3.8 : isHoverOnly ? 3.0 : 2.6) / safeScale;
        const cornerRadius = 7;

        this.ctx.save();
        this.ctx.lineCap = 'round';
        this.ctx.lineJoin = 'round';
        this.ctx.setLineDash([]);

        if (isDimmed) {
            this.ctx.globalAlpha = 0.16;
        }

        // 1. 白色外护边（Halo / Casing），令 90° 交叉点呈现清晰层次感
        this.traceRoundedWirePath(pts, cornerRadius);
        this.ctx.strokeStyle = isDimmed ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.92)';
        this.ctx.lineWidth = haloWidth;
        this.ctx.stroke();

        // 2. 仅选中聚焦态添加柔和同色外发光（悬停不发光不晃眼）
        if (isFocused) {
            this.ctx.shadowColor = wireColor;
            this.ctx.shadowBlur = (isSelected ? 7 : 2.5) / safeScale;
        }

        // 3. 实色主导线
        this.traceRoundedWirePath(pts, cornerRadius);
        this.ctx.strokeStyle = wireColor;
        this.ctx.lineWidth = wireWidth;
        this.ctx.stroke();

        // 4. 起止端精致引脚焊点（清除阴影后绘制）
        this.ctx.shadowBlur = 0;
        const dotRadius = (isFocused || isHoverOnly ? 2.6 : 2.0) / safeScale;
        this.ctx.fillStyle = wireColor;
        const startPt = pts[0];
        const endPt = pts[pts.length - 1];
        this.ctx.beginPath();
        this.ctx.arc(startPt.x, startPt.y, dotRadius, 0, Math.PI * 2);
        this.ctx.arc(endPt.x, endPt.y, dotRadius, 0, Math.PI * 2);
        this.ctx.fill();

        this.ctx.restore();
    }

    /**
     * 绘制临时连线（拖拽过程中的连线）
     */
    drawTempConnection() {
        if (!this.pinInteraction.tempConnection) return;

        const tempConn = this.pinInteraction.tempConnection;
        if (!tempConn.path || tempConn.path.length < 2) return;

        this.ctx.save();

        // 设置虚线样式
        this.ctx.strokeStyle = '#2196f3';
        this.ctx.lineWidth = 2 / this.scale;
        this.ctx.lineCap = 'round';
        this.ctx.lineJoin = 'round';
        this.ctx.setLineDash([5 / this.scale, 5 / this.scale]);

        this.ctx.beginPath();

        if (tempConn.isEditing && tempConn.originalConnection) {
            // 编辑模式：从固定端点指向新位置
            const fixedEnd = this.pinInteraction.editingEnd === 'source'
                ? tempConn.originalConnection.target.position
                : tempConn.originalConnection.source.position;

            // 绘制从固定端点到鼠标当前位置的线
            this.ctx.moveTo(fixedEnd.x, fixedEnd.y);
            this.ctx.lineTo(tempConn.currentPos.x, tempConn.currentPos.y);
        } else {
            // 新建连线模式：绘制完整路径
            tempConn.path.forEach((point, index) => {
                if (index === 0) {
                    this.ctx.moveTo(point.x, point.y);
                } else {
                    this.ctx.lineTo(point.x, point.y);
                }
            });
        }

        this.ctx.stroke();

        // 恢复线条样式
        this.ctx.setLineDash([]);

        this.ctx.restore();
    }

    /**
     * 绘制连线编辑符号
     * @param {Object} connection - 连线对象
     */
    drawConnectionEditHandles(connection) {
        if (!connection) return;

        this.ctx.save();

        // 设置编辑符号样式
        const handleSize = 14; // 编辑符号大小
        const crossSize = 10;  // +号大小

        // 绘制源端编辑符号
        this.drawEditHandle(connection.source.position, 'source');

        // 绘制目标端编辑符号
        this.drawEditHandle(connection.target.position, 'target');

        this.ctx.restore();
    }

    /**
     * 绘制单个编辑符号
     * @param {Object} position - 位置 {x, y}
     * @param {string} type - 类型 ('source' 或 'target')
     */
    drawEditHandle(position, type) {
        const { x, y } = position;
        const handleSize = 14;
        const crossSize = 10;

        // 设置颜色：源端绿色，目标端橙色
        const color = type === 'source' ? '#4caf50' : '#ff9800';

        // 绘制圆圈背景
        this.ctx.strokeStyle = color;
        this.ctx.lineWidth = 2 / this.scale;
        this.ctx.beginPath();
        this.ctx.arc(x, y, handleSize / 2 / this.scale, 0, 2 * Math.PI);
        this.ctx.stroke();

        // 绘制+号
        this.ctx.strokeStyle = color;
        this.ctx.lineWidth = 2 / this.scale;
        this.ctx.lineCap = 'round';

        // 水平线
        this.ctx.beginPath();
        this.ctx.moveTo(x - crossSize / 2 / this.scale, y);
        this.ctx.lineTo(x + crossSize / 2 / this.scale, y);
        this.ctx.stroke();

        // 垂直线
        this.ctx.beginPath();
        this.ctx.moveTo(x, y - crossSize / 2 / this.scale);
        this.ctx.lineTo(x, y + crossSize / 2 / this.scale);
        this.ctx.stroke();
    }

    /**
     * 绘制元件名称
     * @param {Object} rect - 元件矩形区域
     * @param {string} name - 元件名称
     * @param {number} rotation - 元件旋转角度（度）
     */
    drawComponentName(rect, name, rotation = 0) {
        const componentName = name || '未命名元件';

        // 保存当前上下文状态
        this.ctx.save();

        // 设置文字样式（与元件设计器保持一致，不跟随画布缩放）
        this.ctx.fillStyle = '#333';
        const baseFontSize = Math.max(12, Math.min(16, rect.width / 8));
        this.ctx.font = `${baseFontSize}px Arial`;
        this.ctx.textAlign = 'center';
        this.ctx.textBaseline = 'middle';

        // 计算文字位置（元件中心）
        const textX = rect.x + rect.width / 2;
        const textY = rect.y + rect.height / 2;

        // 根据旋转角度决定文字方向，确保文字始终保持水平可读
        let textRotation = 0;

        // 根据元件旋转角度调整文字方向，使文字始终水平显示
        switch (rotation) {
            case 0:
                textRotation = 0; // 水平显示
                break;
            case 90:
                textRotation = -Math.PI / 2; // 逆时针旋转90度，保持水平可读
                break;
            case 180:
                textRotation = 0; // 水平显示
                break;
            case 270:
                textRotation = -Math.PI / 2; // 逆时针旋转90度，保持水平可读
                break;
            default:
                textRotation = 0;
        }

        // 添加旋转和方向的日志
        const direction = this.getDirectionFromRotation(rotation);

        // 应用文字旋转
        if (textRotation !== 0) {
            this.ctx.translate(textX, textY);
            this.ctx.rotate(textRotation);
            this.ctx.fillText(componentName, 0, 0);
        } else {
            this.ctx.fillText(componentName, textX, textY);
        }

        // 恢复上下文状态
        this.ctx.restore();
    }

    /**
     * 绘制元件引脚
     * @param {Object} rect - 元件矩形区域
     * @param {Object} pins - 引脚数据
     * @param {string} [componentId] - 元件实例 ID
     * @param {Set<string>|null} [suppressedPinKeys] - 当前切换为大胶囊而隐藏原标签的引脚键集合
     */
    drawComponentPins(rect, pins, componentId = '', suppressedPinKeys = null) {
        if (!pins) return;

        const pinCalculator = new CanvasPinPositionCalculator(rect);
        const allPins = pinCalculator.calculateAllPositions(pins);

        allPins.forEach(pin => {
            this.drawPin(pin, componentId, suppressedPinKeys);
        });
    }

    /**
     * 绘制单个引脚
     * @param {Object} pin - 引脚数据
     * @param {string} [componentId] - 元件实例 ID
     * @param {Set<string>|null} [suppressedPinKeys] - 当前切换为大胶囊而隐藏原标签的引脚键集合
     */
    drawPin(pin, componentId = '', suppressedPinKeys = null) {
        const { position, pinName, type, side } = pin;
        const pinSize = 12 / this.scale; // 引脚尺寸（中等尺寸）

        // 根据边确定引脚的矩形位置（引脚与边线重合）
        let pinX, pinY, pinWidth, pinHeight;

        switch (side) {
            case 'side1': // 上边 - 引脚在元件上方突出
                pinX = position.x - pinSize / 2; // 中心点向左偏移半个引脚宽度
                pinY = position.y - pinSize / 2; // 向上突出
                pinWidth = pinSize;
                pinHeight = pinSize / 2;
                break;
            case 'side2': // 右边 - 引脚在元件右边突出
                pinX = position.x; // 从元件右边线开始
                pinY = position.y - pinSize / 2; // 中心点向上偏移半个引脚高度
                pinWidth = pinSize / 2; // 向右突出
                pinHeight = pinSize;
                break;
            case 'side3': // 下边 - 引脚在元件下方突出
                pinX = position.x - pinSize / 2; // 中心点向左偏移半个引脚宽度
                pinY = position.y; // 从元件下边线开始，向下突出
                pinWidth = pinSize;
                pinHeight = pinSize / 2;
                break;
            case 'side4': // 左边 - 引脚在元件左边突出
                pinX = position.x - pinSize / 2; // 向左突出
                pinY = position.y - pinSize / 2; // 中心点向上偏移半个引脚高度
                pinWidth = pinSize / 2;
                pinHeight = pinSize;
                break;
            default:
                pinX = position.x - pinSize / 2;
                pinY = position.y - pinSize / 2;
                pinWidth = pinSize;
                pinHeight = pinSize;
        }

        // 绘制引脚矩形
        this.ctx.fillStyle = this.getPinColor(type);
        this.ctx.fillRect(pinX, pinY, pinWidth, pinHeight);

        // 绘制边框
        this.ctx.strokeStyle = '#333';
        this.ctx.lineWidth = 1 / this.scale;
        this.ctx.strokeRect(pinX, pinY, pinWidth, pinHeight);

        // 若该引脚当前正处于悬停/选中连线的大胶囊模式，则跳过常规外置标签避免重影
        const isSuppressed =
            Boolean(suppressedPinKeys && componentId) &&
            (suppressedPinKeys.has(`${componentId}::id::${pin.pinId}`) ||
                suppressedPinKeys.has(`${componentId}::name::${pinName}`));
        if (!isSuppressed) {
            this.drawPinLabel(pin);
        }
    }

    /**
     * 获取当前悬停或选中连线两端的引脚胶囊渲染数据与需要隐藏常规标签的引脚键集合。
     * @returns {{
     *   connection: Object,
     *   wireColor: string,
     *   endpoints: Array<{
     *     componentId: string,
     *     pinId: string,
     *     pinName: string,
     *     position: { x: number, y: number },
     *     dir: { dx: number, dy: number },
     *     isVertical: boolean
     *   }>,
     *   suppressedKeys: Set<string>
     * }|null}
     */
    getActiveWireCapsuleEndpoints() {
        const effectiveHover = this.getEffectiveHoveredWire();
        const activeConn = effectiveHover || this.selectedConnection;
        if (!activeConn) {
            return null;
        }

        const wireColor = this.resolveConnectionColor(activeConn);
        /** @type {Set<string>} */
        const suppressedKeys = new Set();
        const endpoints = [];

        for (const ep of [activeConn.source, activeConn.target]) {
            if (!ep) continue;
            const compId = ep.instanceId || ep.componentId;
            if (!compId) continue;

            const comp = this.components.find((c) => c.id === compId);
            const pinIdentifier = ep.pinId || ep.pinName;
            const pinInfo = comp ? this.getPinInfo(comp, pinIdentifier) : null;
            const resolvedPinId = pinInfo?.pinId || ep.pinId || '';
            const resolvedPinName = pinInfo?.pinName || ep.pinName || ep.pinId || '';
            if (!resolvedPinName) continue;

            const position =
                (comp ? this.getRotatedPinPosition(comp, resolvedPinId || resolvedPinName) : null) ||
                ep.position;
            if (!position) continue;

            const side = pinInfo?.side || ep.side;
            const dir = side
                ? this.getPinSideDirection(side, comp?.rotation || 0)
                : { dx: 1, dy: 0 };
            const isVertical = Math.abs(dir.dy) > Math.abs(dir.dx);

            if (resolvedPinId) {
                suppressedKeys.add(`${compId}::id::${resolvedPinId}`);
            } else {
                suppressedKeys.add(`${compId}::name::${resolvedPinName}`);
            }

            endpoints.push({
                componentId: compId,
                pinId: resolvedPinId,
                pinName: resolvedPinName,
                position,
                dir,
                isVertical
            });
        }

        if (endpoints.length === 0) {
            return null;
        }

        return {
            connection: activeConn,
            wireColor,
            endpoints,
            suppressedKeys
        };
    }

    /**
     * 在画布顶层绘制悬停或选中连线两端的语义色大胶囊，朝向自动对齐引出线条：
     * - 水平引出（左/右）为横向胶囊；
     * - 竖向引出（上/下）为纵向胶囊（逆时针旋转 90°）。
     * @param {{
     *   wireColor: string,
     *   endpoints: Array<{
     *     pinName: string,
     *     position: { x: number, y: number },
     *     dir: { dx: number, dy: number },
     *     isVertical: boolean
     *   }>
     * }} capsuleState
     * @returns {void}
     */
    drawActiveWirePinCapsules(capsuleState) {
        if (!capsuleState || !Array.isArray(capsuleState.endpoints) || capsuleState.endpoints.length === 0) {
            return;
        }

        const safeScale = Math.max(this.scale || 1, 0.35);
        // 缩放自适应：画布缩小时保持胶囊清晰可读，放大时保持比例克制
        const uiScale = 1 / Math.min(Math.max(safeScale, 0.55), 1.35);
        const fontSize = 10 * uiScale;
        const padX = 6.5 * uiScale;
        const pillThick = 15.5 * uiScale;
        const gapFromPin = Math.max(9.5 / safeScale, 9 * uiScale);
        const fillColor = capsuleState.wireColor === '#d99b00' ? '#c28800' : capsuleState.wireColor;

        this.ctx.save();
        this.ctx.font = `700 ${fontSize}px "Segoe UI", "Microsoft YaHei", Arial, sans-serif`;
        this.ctx.textAlign = 'center';
        this.ctx.textBaseline = 'middle';

        for (const ep of capsuleState.endpoints) {
            const textWidth = this.ctx.measureText(ep.pinName).width;
            const pillLen = Math.max(24 * uiScale, textWidth + padX * 2);

            const nx = ep.isVertical ? 0 : (ep.dir.dx >= 0 ? 1 : -1);
            const ny = ep.isVertical ? (ep.dir.dy >= 0 ? 1 : -1) : 0;

            const cx = ep.position.x + nx * (gapFromPin + pillLen / 2);
            const cy = ep.position.y + ny * (gapFromPin + pillLen / 2);
            // 竖向引出的线条对应胶囊逆时针旋转 90°，横向引出保持 0°
            const angle = ep.isVertical ? -Math.PI / 2 : 0;

            this.ctx.save();
            this.ctx.translate(cx, cy);
            if (angle !== 0) {
                this.ctx.rotate(angle);
            }

            // 语义色胶囊主体 + 柔和阴影
            this.ctx.shadowColor = 'rgba(15, 23, 42, 0.24)';
            this.ctx.shadowBlur = 5 * uiScale;
            this.ctx.shadowOffsetX = 0;
            this.ctx.shadowOffsetY = 0;
            this.roundedRect(-pillLen / 2, -pillThick / 2, pillLen, pillThick, pillThick / 2);
            this.ctx.fillStyle = fillColor;
            this.ctx.fill();

            // 白色外描边（清除阴影确保边缘利落）
            this.ctx.shadowBlur = 0;
            this.ctx.strokeStyle = '#ffffff';
            this.ctx.lineWidth = 1.8 * uiScale;
            this.ctx.stroke();

            // 高对比纯白加粗引脚名
            this.ctx.fillStyle = '#ffffff';
            this.ctx.fillText(ep.pinName, 0, 0.4 * uiScale);

            this.ctx.restore();
        }

        this.ctx.restore();
    }

    /**
     * 绘制引脚标签
     * @param {Object} pin - 引脚数据
     */
    drawPinLabel(pin) {
        const { position, pinName, side } = pin;
        const fontSize = 10 / this.scale;

        // 设置标签样式
        this.ctx.fillStyle = '#333';
        this.ctx.font = `${fontSize}px Arial`;

        let labelX = position.x;
        let labelY = position.y;
        let rotation = 0; // 旋转角度（弧度）

        // 根据边调整标签位置和文字方向
        const pinHeight = 12 / this.scale; // 引脚高度（中等尺寸）
        const textOffset = pinHeight * 2 + 4 / this.scale; // 两个引脚高度 + 额外间距

        switch (side) {
            case 'side1': // 上边 - 文字顺时针旋转90度（纵向向上）
                labelY -= textOffset;
                rotation = Math.PI / 2; // 顺时针90度
                this.ctx.textAlign = 'center';
                this.ctx.textBaseline = 'middle';
                break;
            case 'side2': // 右边 - 文字水平向右
                labelX += textOffset;
                rotation = 0; // 不旋转
                this.ctx.textAlign = 'left';
                this.ctx.textBaseline = 'middle';
                break;
            case 'side3': // 下边 - 文字逆时针旋转90度（纵向向下）
                labelY += textOffset;
                rotation = -Math.PI / 2; // 逆时针90度
                this.ctx.textAlign = 'center';
                this.ctx.textBaseline = 'middle';
                break;
            case 'side4': // 左边 - 文字水平向左
                labelX -= textOffset;
                rotation = 0; // 不旋转
                this.ctx.textAlign = 'right';
                this.ctx.textBaseline = 'middle';
                break;
            default:
                this.ctx.textAlign = 'center';
                this.ctx.textBaseline = 'middle';
        }

        // 保存上下文状态
        this.ctx.save();

        // 应用旋转
        if (rotation !== 0) {
            this.ctx.translate(labelX, labelY);
            this.ctx.rotate(rotation);
            this.ctx.fillText(pinName, 0, 0);
        } else {
            this.ctx.fillText(pinName, labelX, labelY);
        }

        // 恢复上下文状态
        this.ctx.restore();
    }

    /**
     * 获取引脚颜色
     * @param {string} type - 引脚类型
     * @returns {string} 颜色值
     */
    getPinColor(type) {
        const colorMap = {
            'power': '#dc3545',       // 红色 - 电源
            'ground': '#000000',     // 黑色 - 地
            'digital_io': '#28a745', // 绿色 - 数字I/O
            'analog_io': '#ffc107',  // 黄色 - 模拟I/O
            'special': '#6f42c1'     // 紫色 - 特殊引脚
        };

        return colorMap[type] || '#667eea'; // 默认蓝色
    }

    /**
     * 处理拖拽悬停事件
     * @param {DragEvent} e - 拖拽事件
     */
    handleDragOver(e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';

        // 显示拖拽反馈
        this.canvas.style.border = '2px dashed #667eea';
        this.canvas.style.backgroundColor = 'rgba(102, 126, 234, 0.05)';

        // 在拖拽过程中持续更新鼠标坐标
        this.updateMouseCoordinates(e);
    }

    /**
     * 处理拖拽离开事件
     * @param {DragEvent} e - 拖拽事件
     */
    handleDragLeave(e) {
        // 恢复原始样式
        this.canvas.style.border = '';
        this.canvas.style.backgroundColor = '';
    }

    /**
     * 处理放置事件
     * @param {DragEvent} e - 拖拽事件
     */
    handleDrop(e) {
        e.preventDefault();

        // 恢复原始样式
        this.canvas.style.border = '';
        this.canvas.style.backgroundColor = '';

        try {
            // 获取拖拽的数据
            const componentData = JSON.parse(e.dataTransfer.getData('application/json'));

            // 计算放置位置（世界坐标）
            const rect = this.canvas.getBoundingClientRect();
            const canvasX = e.clientX - rect.left;
            const canvasY = e.clientY - rect.top;

            // 转换为世界坐标
            const worldX = Math.round((canvasX - this.offsetX) / this.scale);
            const worldY = Math.round((canvasY - this.offsetY) / this.scale);

            // 拖放新元件时校验防重叠：若目标处已被占用则自动放置到附近空位
            const placement = this.findNearestFreePosition(componentData, worldX, worldY, 0);

            // 创建元件实例
            this.addComponent(componentData, placement.x, placement.y);
            if (placement.shifted) {
                this.showSaveNotification('目标位置已有元件，已自动放置到附近空位');
            }

            console.log(`元件 "${componentData.name}" 已放置在位置 (${placement.x}, ${placement.y})`);

        } catch (error) {
            console.error('放置元件失败:', error);
            this.showDropError('放置元件失败，请重试');
        }
    }

    /**
     * 添加元件到画布
     * @param {Object} componentData - 元件数据
     * @param {number} x - X坐标
     * @param {number} y - Y坐标
     * @param {string} instanceId - 元件实例ID（可选，用于项目导入）
     * @param {string} orientation - 元件朝向（可选，up/down/left/right）
     */
    addComponent(componentData, x, y, instanceId = null, orientation = 'up') {
        // 保存状态用于撤回
        this.saveState();

        // 将orientation转换为direction
        const directionMap = {
            'up': 'up',
            'down': 'down',
            'left': 'left',
            'right': 'right'
        };
        const direction = directionMap[orientation] || 'up';

        // 根据朝向设置旋转角度
        const rotationMap = {
            'up': 0,
            'right': 90,
            'down': 180,
            'left': 270
        };
        const rotation = rotationMap[orientation] || 0;

        // 创建元件实例
        let componentId;
        if (instanceId) {
            // 如果提供了instanceId，使用它（用于项目加载）
            componentId = instanceId;
        } else {
            // 否则生成一个稳定的ID（基于元件类型和位置）
            const baseId = componentData.id || 'unknown';
            const posKey = `${Math.round(x)}_${Math.round(y)}`;
            componentId = `${baseId}_${posKey}`;
        }

        const componentInstance = {
            id: componentId, // 使用稳定的ID
            data: componentData,
            position: { x, y },
            rotation: rotation, // 根据orientation设置旋转角度
            direction: direction, // 根据orientation设置方向
            scale: 1,
            selected: false // 初始状态为未选中
        };

        // 添加到元件列表
        this.components.push(componentInstance);

        // 标记项目为已修改
        this.markProjectAsModified();

        // 触发重新渲染
        this.draw();

        return componentInstance;
    }

    /**
     * 无向引脚对键：(A,p1)-(B,p2) 与 (B,p2)-(A,p1) 等价，用于程序化去重。
     * @param {string} compIdA
     * @param {string} pinA
     * @param {string} compIdB
     * @param {string} pinB
     * @returns {string}
     */
    connectionPinPairKey(compIdA, pinA, compIdB, pinB) {
        const pa = String(pinA || '');
        const pb = String(pinB || '');
        const x = `${String(compIdA)}:${pa}`;
        const y = `${String(compIdB)}:${pb}`;
        return x < y ? `${x}||${y}` : `${y}||${x}`;
    }

    /**
     * 若已存在连接同一对引脚的连线则返回该连线（与手动连线「同端点对仅一条」一致）。
     * @param {Object} sourceComponent
     * @param {Object} targetComponent
     * @param {string} srcPin
     * @param {string} tgtPin
     * @returns {Object|null}
     */
    findDuplicatePinPairConnection(sourceComponent, targetComponent, srcPin, tgtPin) {
        const k = this.connectionPinPairKey(
            sourceComponent.id,
            srcPin,
            targetComponent.id,
            tgtPin
        );
        for (const c of this.connections) {
            const sc = c.source.componentId || c.source.instanceId;
            const tc = c.target.componentId || c.target.instanceId;
            const sp = c.source.pinId || c.source.pinName;
            const tp = c.target.pinId || c.target.pinName;
            if (!sc || !tc) continue;
            if (this.connectionPinPairKey(sc, sp, tc, tp) === k) {
                return c;
            }
        }
        return null;
    }

    /**
     * 添加连线到画布
     * @param {Object} connectionData - 连线数据
     */
    addConnection(connectionData) {
        // 查找源元件和目标元件
        // 支持手动创建的连线（使用componentId）和导入的连线（使用instanceId）
        const sourceId = connectionData.source.instanceId || connectionData.source.componentId;
        const targetId = connectionData.target.instanceId || connectionData.target.componentId;

        const sourceComponent = this.components.find(comp => comp.id === sourceId);
        const targetComponent = this.components.find(comp => comp.id === targetId);

        if (!sourceComponent || !targetComponent) {
            console.warn('无法找到连线的源元件或目标元件:', sourceId, targetId);
            console.warn('连线数据:', connectionData);
            return null;
        }

        const srcPin = connectionData.source.pinId || connectionData.source.pinName;
        const tgtPin = connectionData.target.pinId || connectionData.target.pinName;

        // 计算连线端点位置
        const sourcePos = this.calculatePinPosition(sourceComponent, srcPin);
        const targetPos = this.calculatePinPosition(targetComponent, tgtPin);

        if (!sourcePos || !targetPos) {
            console.warn('无法计算连线端点位置');
            return null;
        }

        const dup = this.findDuplicatePinPairConnection(sourceComponent, targetComponent, srcPin, tgtPin);
        if (dup) {
            console.debug(
                '[canvas] addConnection 跳过重复引脚对，沿用已有连线',
                dup.id,
                sourceComponent.id,
                srcPin,
                targetComponent.id,
                tgtPin
            );
            return dup;
        }

        // 保存状态用于撤回（仅实际新增连线时入栈，避免 skill 多轮重复 add 污染撤销栈）
        this.saveState();

        // 从pinId解析side信息 (格式: side-order)
        const parseSideFromPinId = (pinId) => {
            const parts = pinId.split('-');
            return parts.length >= 2 ? parts[0] : 'unknown';
        };

        const sourceSide = parseSideFromPinId(srcPin);
        const targetSide = parseSideFromPinId(tgtPin);

        // 创建连线实例
        const connectionInstance = {
            id: connectionData.id,
            source: {
                ...connectionData.source,
                instanceId: connectionData.source.instanceId || connectionData.source.componentId || sourceComponent.id, // 确保instanceId正确设置
                componentId: sourceComponent.id, // 添加componentId以支持更新逻辑
                side: sourceSide, // 添加side信息
                position: sourcePos
            },
            target: {
                ...connectionData.target,
                instanceId: connectionData.target.instanceId || connectionData.target.componentId || targetComponent.id, // 确保instanceId正确设置
                componentId: targetComponent.id, // 添加componentId以支持更新逻辑
                side: targetSide, // 添加side信息
                position: targetPos
            },
            path: connectionData.path || [],
            wireType: connectionData.wireType,
            style: connectionData.style || { thickness: 2, dashPattern: [] },
            selected: false
        };

        // 如果没有自定义路径，使用计算的端点位置（临时；正交路径见下方 updateConnectionPath）
        if (!connectionInstance.path || connectionInstance.path.length < 2) {
            connectionInstance.path = [sourcePos, targetPos];
        }

        // 添加到连线列表
        this.connections.push(connectionInstance);

        // 注册到间距管理器（确保长度计算正确）
        const wireInfo = {
            source: {
                componentId: connectionInstance.source.componentId,
                side: connectionInstance.source.side,
                pinName: connectionInstance.source.pinName
            },
            target: {
                componentId: connectionInstance.target.componentId,
                side: connectionInstance.target.side,
                pinName: connectionInstance.target.pinName
            },
            path: connectionInstance.path
        };

        this.wireSpacingManager.registerWire(connectionInstance.id, wireInfo);

        /**
         * 统一由代价感知正交分轨路由器重排（批量加载项目期间由外部完成后统一执行一次 rerouteAllConnections）。
         */
        if (!this._isBatchLoadingConnections) {
            this.rerouteAllConnections();
        }

        // 标记项目为已修改（批量加载项目不触发修改标记）
        if (!this._isBatchLoadingConnections) {
            this.markProjectAsModified();
            this.draw();
        }

        return connectionInstance;
    }

    /**
     * 清除所有元件
     */
    clearComponents() {
        this.components = [];
        this.connections = []; // 同时清除连线
        this.selectedConnection = null;
        this.hoveredConnection = null;
        this.updateCanvasWireStatusBar();

        // 清理间距管理器的状态
        this.wireSpacingManager.sideWires.clear();
        this.wireSpacingManager.wireRegistry.clear();

        this.draw();
    }

    /**
     * 计算元件上指定引脚的实际位置
     * @param {Object} component - 元件实例
     * @param {string} pinId - 引脚ID (格式: side-order)
     * @returns {Object} 引脚位置 {x, y}
     */
    calculatePinPosition(component, pinId) {
        const { data, position, rotation } = component;
        const { x: compX, y: compY } = position;

        // 计算元件边界
        const width = data.dimensions?.width || 80;
        const height = data.dimensions?.height || 60;
        const halfWidth = width / 2;
        const halfHeight = height / 2;

        // 创建元件矩形区域（未旋转状态）
        const componentRect = {
            x: compX - halfWidth,
            y: compY - halfHeight,
            width: width,
            height: height
        };

        // 获取所有引脚位置（未旋转状态下的位置）
        const pinCalculator = new CanvasPinPositionCalculator(componentRect);
        const allPins = pinCalculator.calculateAllPositions(data.pins);

        // 找到指定引脚
        const pin = allPins.find(p => p.pinId === pinId);
        if (!pin) {
            console.warn('未找到引脚:', pinId, '在元件:', data.name);
            return { x: compX, y: compY }; // 返回元件中心作为默认位置
        }

        // 对引脚位置进行旋转变换
        const rotatedPosition = this.rotatePoint(pin.position, { x: compX, y: compY }, rotation);

        return rotatedPosition;
    }

    /**
     * 获取所有元件
     */
    getComponents() {
        return this.components;
    }

    /**
     * 显示放置错误提示
     * @param {string} message - 错误消息
     */
    showDropError(message) {
        // 创建错误提示
        const errorDiv = document.createElement('div');
        errorDiv.className = 'drop-error';
        errorDiv.textContent = message;
        errorDiv.style.cssText = `
            position: fixed;
            top: 20px;
            left: 50%;
            transform: translateX(-50%);
            background: #e74c3c;
            color: white;
            padding: 8px 16px;
            border-radius: 20px;
            font-size: 12px;
            z-index: 1001;
            pointer-events: none;
            opacity: 0;
            transition: opacity 0.3s ease;
        `;

        document.body.appendChild(errorDiv);

        // 显示动画
        setTimeout(() => {
            errorDiv.style.opacity = '1';
        }, 10);

        // 3秒后自动隐藏
        setTimeout(() => {
            errorDiv.style.opacity = '0';
            setTimeout(() => {
                if (errorDiv.parentNode) {
                    errorDiv.parentNode.removeChild(errorDiv);
                }
            }, 300);
        }, 3000);
    }

    /**
     * 准备接收拖拽（供悬浮面板调用）
     */
    prepareForDrop() {
        console.log('画布已准备接收拖拽');
    }

    /**
     * 结束拖拽（供悬浮面板调用）
     */
    endDrop() {
        console.log('拖拽结束');
    }
}

// 创建全局画布管理器实例
let canvasManager;

document.addEventListener('DOMContentLoaded', () => {
    canvasManager = new CanvasManager();

    // 导出到全局作用域（在实例创建后）
    window.CanvasManager = CanvasManager;
    window.canvasManager = canvasManager;
    window.canvasInstance = canvasManager; // 添加canvasInstance别名以兼容其他代码

    // 监听标签页切换事件，确保画布正确渲染
    document.addEventListener('tabActivated', (e) => {
        if (e.detail.tabName === 'circuit') {
            // 延迟执行，确保DOM完全更新
            setTimeout(() => {
                if (canvasManager) {
                    canvasManager.forceRender();
                }
            }, 100);
        }
    });

    // 添加页面可见性监听器
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && canvasManager) {
            // 页面变为可见时，强制重新渲染
            setTimeout(() => {
                canvasManager.forceRender();
            }, 50);
        }
    });

    // 添加Intersection Observer监听
    const canvasElement = document.getElementById('main-canvas');
    if (canvasElement && canvasElement.parentElement && window.IntersectionObserver) {
        const observer = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting && canvasManager) {
                    // 画布变为可见时，强制重新渲染
                    setTimeout(() => {
                        canvasManager.forceRender();
                    }, 100);
                }
            });
        }, {
            threshold: 0.1 // 当10%的画布可见时触发
        });

        observer.observe(canvasElement.parentElement);
    }
});

/**
 * 画布引脚位置计算器
 * 负责计算元件引脚在画布上的准确位置
 * 与元件设计器的算法完全一致
 */
class CanvasPinPositionCalculator {
    constructor(componentRect) {
        this.componentRect = componentRect;
    }

    /**
     * 计算所有引脚的位置
     * @param {Object} pins - 引脚数据结构
     * @returns {Array} 所有引脚的位置信息
     */
    calculateAllPositions(pins) {
        const allPins = [];

        // 处理四个边的引脚
        const sides = ['side1', 'side2', 'side3', 'side4'];

        sides.forEach(side => {
            if (pins[side] && pins[side].length > 0) {
                const sidePins = this.calculateSidePositions(pins[side], side);
                allPins.push(...sidePins);
            }
        });

        return allPins;
    }

    /**
     * 计算指定边引脚的位置
     * @param {Array} pins - 该边的引脚数组
     * @param {string} side - 边名称 ('side1', 'side2', 'side3', 'side4')
     * @returns {Array} 该边引脚的位置信息
     */
    calculateSidePositions(pins, side) {
        if (!pins || pins.length === 0) return [];

        const positions = [];
        const rect = this.componentRect;

        pins.forEach((pin, index) => {
            const position = this.getPinPosition(side, index, pins.length);
            positions.push({
                ...pin,
                pinId: `${side}-${pin.order}`, // 生成 pinId: side-order 格式
                position: position,
                side: side
            });
        });

        return positions;
    }

    /**
     * 获取引脚位置
     * @param {string} side - 边名称
     * @param {number} index - 引脚索引
     * @param {number} totalPins - 该边总引脚数
     * @returns {Object} 引脚位置 {x, y}
     */
    getPinPosition(side, index, totalPins) {
        const rect = this.componentRect;
        const spacing = this.getSpacing(totalPins);
        const margin = 15; // 边界距离（目标范围10-20px）

        switch (side) {
            case 'side1': // 上边 - 水平居中布局
            case 'side3': // 下边 - 水平居中布局
                if (totalPins > 0) {
                    const pinWidth = 12; // 引脚宽度（中等尺寸）

                    // 计算实际需要的布局宽度：引脚数 * 引脚宽度 + (引脚数 - 1) * 间距
                    const layoutWidth = totalPins * pinWidth + (totalPins - 1) * spacing;

                    // 确保布局宽度不超过元件宽度减去边界
                    const availableWidth = rect.width - 2 * margin;
                    const actualLayoutWidth = Math.min(layoutWidth, availableWidth);

                    // 计算起始位置，使整体居中
                    const startX = rect.x + (rect.width - actualLayoutWidth) / 2;
                    // 每个引脚的位置：起始位置 + 引脚索引 * (引脚宽度 + 间距) + 引脚宽度/2（居中）
                    const x = startX + index * (pinWidth + spacing) + pinWidth / 2;
                    const y = side === 'side1' ? rect.y : rect.y + rect.height;
                    return { x, y };
                }
                return { x: rect.x + rect.width / 2, y: rect.y };

            case 'side2': // 右边 - 垂直居中布局
            case 'side4': // 左边 - 垂直居中布局
                if (totalPins > 0) {
                    const pinHeight = 12; // 引脚高度（中等尺寸）

                    // 计算实际需要的布局高度：引脚数 * 引脚高度 + (引脚数 - 1) * 间距
                    const layoutHeight = totalPins * pinHeight + (totalPins - 1) * spacing;

                    // 确保布局高度不超过元件高度减去边界
                    const availableHeight = rect.height - 2 * margin;
                    const actualLayoutHeight = Math.min(layoutHeight, availableHeight);

                    // 计算起始位置，使整体居中
                    const startY = rect.y + (rect.height - actualLayoutHeight) / 2;
                    // 每个引脚的位置：起始位置 + 引脚索引 * (引脚高度 + 间距) + 引脚高度/2（居中）
                    const y = startY + index * (pinHeight + spacing) + pinHeight / 2;
                    const x = side === 'side2' ? rect.x + rect.width : rect.x;
                    return { x, y };
                }
                return { x: rect.x, y: rect.y + rect.height / 2 };

            default:
                return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
    }

    /**
     * 获取引脚间距
     * @param {number} totalPins - 引脚总数
     * @returns {number} 间距值
     */
    getSpacing(totalPins) {
        // 引脚间距策略：随着引脚数量增加，间距逐渐减小
        if (totalPins <= 2) return 10;      // 2个及以下：10px
        if (totalPins <= 4) return 8;       // 3-4个：8px
        if (totalPins <= 6) return 6;       // 5-6个：6px
        return 4;                           // 7个以上：4px
    }
}

/**
 * 连线间距管理器
 * 负责管理连线间的间距，确保可读性和美观性
 */
class WireSpacingManager {
    constructor() {
        // 间距配置
        this.config = {
            defaultOutletLength: 10,    // 默认引出线段长度
            outletLengthIncrement: 10,  // 引出线段长度增量
            minWireSpacing: 10          // 最小线条间距
        };

        // 跟踪每条边的连线情况
        // 结构: Map<componentId, Map<side, Array<wireId>>>
        this.sideWires = new Map();

        // 连线注册表
        this.wireRegistry = new Map();
    }

    /**
     * 注册连线
     * @param {string} wireId - 连线ID
     * @param {Object} wireInfo - 连线信息
     */
    registerWire(wireId, wireInfo) {
        this.wireRegistry.set(wireId, wireInfo);

        // 先注册到边的连线列表中
        const sourceKey = `${wireInfo.source.componentId}-${wireInfo.source.side}`;
        const targetKey = `${wireInfo.target.componentId}-${wireInfo.target.side}`;

        this._addToSide(sourceKey, wireId);
        if (sourceKey !== targetKey) {
            this._addToSide(targetKey, wireId);
        }

        // 在注册完成后，基于在列表中的实际位置分配固定的引出长度
        // 这样可以确保长度分配是基于连线在列表中的顺序，而不是创建顺序
        const sourceOutletLength = this.calculateOutletLength(
            wireInfo.source.componentId,
            wireInfo.source.side,
            wireId
        );
        const targetOutletLength = this.calculateOutletLength(
            wireInfo.target.componentId,
            wireInfo.target.side,
            wireId
        );

        // 保存分配的长度
        wireInfo.source.outletLength = sourceOutletLength;
        wireInfo.target.outletLength = targetOutletLength;

        // 调试日志
        console.log(`连线 ${wireId} 已注册:`);
        console.log(`  源边 ${sourceKey}: ${this.sideWires.get(sourceKey)?.length || 0} 条连线`);
        console.log(`  源长度: ${wireInfo.source.outletLength}px, 目标长度: ${wireInfo.target.outletLength}px`);
        if (sourceKey !== targetKey) {
            console.log(`  目标边 ${targetKey}: ${this.sideWires.get(targetKey)?.length || 0} 条连线`);
        }
    }

    /**
     * 注销连线
     * @param {string} wireId - 连线ID
     */
    unregisterWire(wireId) {
        if (!this.wireRegistry.has(wireId)) return [];

        const wireInfo = this.wireRegistry.get(wireId);

        // 从边的连线列表中移除
        const sourceKey = `${wireInfo.source.componentId}-${wireInfo.source.side}`;
        const targetKey = `${wireInfo.target.componentId}-${wireInfo.target.side}`;

        this._removeFromSide(sourceKey, wireId);
        if (sourceKey !== targetKey) {
            this._removeFromSide(targetKey, wireId);
        }

        this.wireRegistry.delete(wireId);

        // 删除连线后，重新分配该边上剩余连线的长度
        const sourceParts = sourceKey.split('-');
        const targetParts = targetKey.split('-');
        const sidesToUpdate = [];

        if (sourceParts.length >= 2) {
            this.redistributeSideLengths(sourceParts[0], sourceParts[1]);
            sidesToUpdate.push({
                componentId: sourceParts[0],
                side: sourceParts[1]
            });
        }
        if (targetKey !== sourceKey && targetParts.length >= 2) {
            this.redistributeSideLengths(targetParts[0], targetParts[1]);
            sidesToUpdate.push({
                componentId: targetParts[0],
                side: targetParts[1]
            });
        }

        return sidesToUpdate;
    }

    /**
     * 计算引出线段长度
     * @param {string} componentId - 元件ID
     * @param {string} side - 边名称
     * @param {string} wireId - 连线ID
     * @returns {number} 引出线段长度
     */
    calculateOutletLength(componentId, side, wireId) {
        // 获取已注册的连线信息
        const wireInfo = this.wireRegistry.get(wireId);
        if (wireInfo) {
            // 如果连线已注册，检查是否已有固定的引出长度
            const isSource = wireInfo.source.componentId === componentId && wireInfo.source.side === side;
            const isTarget = wireInfo.target.componentId === componentId && wireInfo.target.side === side;

            if (isSource && wireInfo.source.outletLength !== undefined) {
                return wireInfo.source.outletLength;
            }
            if (isTarget && wireInfo.target.outletLength !== undefined) {
                return wireInfo.target.outletLength;
            }
        }

        // 基于连线在列表中的实际位置分配长度
        const sideKey = `${componentId}-${side}`;
        const sideWires = this.sideWires.get(sideKey) || [];

        // 找到当前连线在列表中的位置
        const wireIndex = sideWires.indexOf(wireId);

        if (wireIndex === -1) {
            console.warn(`连线 ${wireId} 不在边 ${sideKey} 的列表中`);
            return this.config.defaultOutletLength;
        }

        // 基于在列表中的位置分配长度：基础长度 + 位置索引 * 增量
        const outletLength = this.config.defaultOutletLength +
                           (wireIndex * this.config.outletLengthIncrement);

        // 调试日志
        console.log(`计算连线 ${wireId} 在边 ${sideKey} 的引出长度:`);
        console.log(`  在列表中的位置: ${wireIndex}, 连线总数: ${sideWires.length}, 计算长度: ${outletLength}px`);

        return outletLength;
    }

    /**
     * 重新分配边的所有连线长度（用于删除连线后重新调整）
     * @param {string} componentId - 元件ID
     * @param {string} side - 边名称
     */
    redistributeSideLengths(componentId, side) {
        const sideKey = `${componentId}-${side}`;
        const sideWires = this.sideWires.get(sideKey) || [];

        console.log(`重新分配边 ${sideKey} 的连线长度，共 ${sideWires.length} 条连线`);

        // 为该边上的每个连线重新分配长度
        sideWires.forEach((wireId, index) => {
            const newLength = this.config.defaultOutletLength +
                            (index * this.config.outletLengthIncrement);

            // 更新连线信息中的长度
            const wireInfo = this.wireRegistry.get(wireId);
            if (wireInfo) {
                const isSource = wireInfo.source.componentId === componentId && wireInfo.source.side === side;
                const isTarget = wireInfo.target.componentId === componentId && wireInfo.target.side === side;

                if (isSource) {
                    wireInfo.source.outletLength = newLength;
                    console.log(`  连线 ${wireId} 源长度更新为: ${newLength}px`);
                }
                if (isTarget) {
                    wireInfo.target.outletLength = newLength;
                    console.log(`  连线 ${wireId} 目标长度更新为: ${newLength}px`);
                }
            }
        });
    }

    /**
     * 检查连线间距是否满足要求
     * @param {string} wireId - 连线ID
     * @param {Array} wirePath - 连线路径
     * @returns {boolean} 是否满足间距要求
     */
    checkWireSpacing(wireId, wirePath) {
        // 简化实现：检查与其他连线的最小距离
        for (const [otherId, otherWire] of this.wireRegistry) {
            if (otherId === wireId) continue;

            const minDistance = this._calculatePathDistance(wirePath, otherWire.path);
            if (minDistance < this.config.minWireSpacing) {
                return false;
            }
        }
        return true;
    }

    /**
     * 添加连线到边的列表
     * @private
     */
    _addToSide(sideKey, wireId) {
        if (!this.sideWires.has(sideKey)) {
            this.sideWires.set(sideKey, []);
        }
        const sideList = this.sideWires.get(sideKey);
        if (!sideList.includes(wireId)) {
            sideList.push(wireId);
        }
    }

    /**
     * 从边的列表中移除连线
     * @private
     */
    _removeFromSide(sideKey, wireId) {
        const sideList = this.sideWires.get(sideKey);
        if (sideList) {
            const index = sideList.indexOf(wireId);
            if (index !== -1) {
                sideList.splice(index, 1);
            }
            // 如果列表为空，清理
            if (sideList.length === 0) {
                this.sideWires.delete(sideKey);
            }
        }
    }

    /**
     * 计算两条路径之间的最小距离
     * @private
     */
    _calculatePathDistance(path1, path2) {
        let minDistance = Infinity;

        // 简化实现：检查每对线段之间的距离
        for (let i = 0; i < path1.length - 1; i++) {
            for (let j = 0; j < path2.length - 1; j++) {
                const dist = this._calculateSegmentDistance(
                    path1[i], path1[i + 1],
                    path2[j], path2[j + 1]
                );
                minDistance = Math.min(minDistance, dist);
            }
        }

        return minDistance;
    }

    /**
     * 计算两条线段之间的最小距离
     * @private
     */
    _calculateSegmentDistance(p1, p2, p3, p4) {
        // 简化的线段距离计算
        const distances = [
            this._pointDistance(p1, p3),
            this._pointDistance(p1, p4),
            this._pointDistance(p2, p3),
            this._pointDistance(p2, p4)
        ];

        return Math.min(...distances);
    }

    /**
     * 计算两点之间的距离
     * @private
     */
    _pointDistance(p1, p2) {
        return Math.sqrt(Math.pow(p1.x - p2.x, 2) + Math.pow(p1.y - p2.y, 2));
    }
}
